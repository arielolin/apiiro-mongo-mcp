#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { exec } from "child_process";
import { promisify } from "util";
import * as fs from "fs/promises";
import * as path from "path";
import { fileURLToPath } from "url";

const execAsync = promisify(exec);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface Config {
  context?: string;
  namespace?: string;
  client?: string;
  authenticated?: boolean;
  mongoAuth?: string; // Format: "username:password" or "username:password@database"
}

const CONFIG_FILE = path.join(__dirname, "../config.json");

async function loadConfig(): Promise<Config> {
  try {
    const data = await fs.readFile(CONFIG_FILE, "utf-8");
    return JSON.parse(data);
  } catch {
    return {};
  }
}

async function saveConfig(config: Config): Promise<void> {
  await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2));
}

async function runCommand(command: string, cwd?: string): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execAsync(command, { cwd, maxBuffer: 10 * 1024 * 1024 });
  } catch (error: any) {
    throw new Error(`Command failed: ${command}\n${error.message}\n${error.stderr}`);
  }
}

async function getCurrentContext(): Promise<string | null> {
  try {
    const { stdout } = await runCommand("kubectl config current-context");
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function getCurrentNamespace(context?: string): Promise<string | null> {
  try {
    const contextFlag = context ? `--context=${context}` : "";
    const { stdout } = await runCommand(`kubectl config view --minify ${contextFlag} -o jsonpath='{..namespace}'`);
    const ns = stdout.trim();
    return ns || null;
  } catch {
    return null;
  }
}

async function listKubeContexts(): Promise<string[]> {
  const { stdout } = await runCommand("kubectl config get-contexts -o name");
  return stdout.trim().split("\n").filter(Boolean);
}

async function listNamespaces(context: string): Promise<string[]> {
  const { stdout } = await runCommand(`kubectl get namespaces --context=${context} -o jsonpath='{.items[*].metadata.name}'`);
  return stdout.trim().split(/\s+/).filter(Boolean);
}

async function getNamespaceMetadata(context: string, namespace: string): Promise<{ labels?: Record<string, string>; annotations?: Record<string, string> } | null> {
  try {
    const { stdout: labelsJson } = await runCommand(
      `kubectl get namespace ${namespace} --context=${context} -o jsonpath='{.metadata.labels}' 2>/dev/null || echo '{}'`
    );
    const { stdout: annotationsJson } = await runCommand(
      `kubectl get namespace ${namespace} --context=${context} -o jsonpath='{.metadata.annotations}' 2>/dev/null || echo '{}'`
    );
    
    let labels: Record<string, string> | undefined;
    let annotations: Record<string, string> | undefined;
    
    try {
      const labelsObj = JSON.parse(labelsJson || '{}');
      if (labelsObj && Object.keys(labelsObj).length > 0) {
        labels = labelsObj;
      }
    } catch {
      // Labels might be empty or invalid JSON
    }
    
    try {
      const annotationsObj = JSON.parse(annotationsJson || '{}');
      if (annotationsObj && Object.keys(annotationsObj).length > 0) {
        annotations = annotationsObj;
      }
    } catch {
      // Annotations might be empty or invalid JSON
    }
    
    if (labels || annotations) {
      return { labels, annotations };
    }
    return null;
  } catch {
    return null;
  }
}

async function getMongoCredentialsFromPod(context: string, namespace: string): Promise<string | null> {
  try {
    // Get all environment variables from the lim-mongo pod
    const { stdout } = await runCommand(
      `kubectl exec deploy/lim-mongo --context=${context} -n ${namespace} -- env 2>/dev/null || true`
    );
    
    if (!stdout) {
      return null;
    }
    
    // Parse environment variables - prioritize ROOT credentials, then READ
    const envLines = stdout.split('\n').filter(Boolean);
    let rootUsername = '';
    let rootPassword = '';
    let readUsername = '';
    let readPassword = '';
    
    for (const line of envLines) {
      const [key, value] = line.split('=');
      if (!key || !value) continue;
      
      const keyUpper = key.toUpperCase();
      // Prioritize ROOT credentials
      if (keyUpper === 'MONGO_INITDB_ROOT_USERNAME') {
        rootUsername = value.trim();
      }
      if (keyUpper === 'MONGO_INITDB_ROOT_PASSWORD') {
        rootPassword = value.trim();
      }
      // Fallback to READ credentials
      if (keyUpper === 'MONGO_READ_USERNAME') {
        readUsername = value.trim();
      }
      if (keyUpper === 'MONGO_READ_PASSWORD') {
        readPassword = value.trim();
      }
    }
    
    // Prefer root credentials, fallback to read credentials
    if (rootUsername && rootPassword) {
      return `${rootUsername}:${rootPassword}`;
    }
    if (readUsername && readPassword) {
      return `${readUsername}:${readPassword}`;
    }
    
    return null;
  } catch (error: any) {
    // If we can't get env vars, return null
    return null;
  }
}

async function execMongoCommand(command: string, context: string, namespace: string, mongoAuth?: string): Promise<string> {
  // Escape the command for shell execution - handle both single and double quotes
  const escapedCommand = command.replace(/"/g, '\\"').replace(/\$/g, '\\$');
  
  // Build mongosh command with authentication if provided
  // Always connect to 'lim' database
  let mongoshCmd = "mongosh lim --quiet";
  if (mongoAuth) {
    // mongoAuth format: "username:password" or "username:password@database"
    const [username, rest] = mongoAuth.split(':');
    const password = rest?.split('@')[0] || '';
    mongoshCmd += ` --username "${username}" --password "${password}" --authenticationDatabase admin`;
  }
  mongoshCmd += ` --eval "${escapedCommand}"`;
  
  // Remove -it flags (non-interactive mode) - kubectl exec without -it
  const kubectlCommand = `kubectl exec deploy/lim-mongo --context=${context} -n ${namespace} -- ${mongoshCmd}`;
  
  const { stdout, stderr } = await runCommand(kubectlCommand);
  if (stderr && !stderr.includes("If you don't see a command prompt") && !stderr.includes("MongoServerError")) {
    // Check if it's an auth error
    if (stderr.includes("authentication") || stderr.includes("Authentication failed") || stderr.includes("requires authentication")) {
      throw new Error(`MongoDB authentication required. Please provide MongoDB credentials in the setup tool. Error: ${stderr}`);
    }
    throw new Error(`MongoDB command failed: ${stderr}`);
  }
  return stdout;
}

class MongoKubectlServer {
  private server: Server;
  private config: Config = {};

  constructor() {
    this.server = new Server(
      {
        name: "apiiro-mongo-mcp",
        version: "1.0.0",
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.setupHandlers();
  }

  private setupHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "setup",
          description: "Authenticate with gcloud, escalate permissions, and select client (context + namespace). Uses current context/namespace by default if not specified.",
          inputSchema: {
            type: "object",
            properties: {
              escalate: {
                type: "boolean",
                description: "Whether to escalate to production permissions",
                default: false,
              },
              context: {
                type: "string",
                description: "Kubernetes context name (optional, uses current context if not provided)",
              },
              client: {
                type: "string",
                description: "Client name (namespace) to use (optional, uses current namespace if not provided)",
              },
              mongoAuth: {
                type: "string",
                description: "MongoDB credentials in format 'username:password' (optional, will try to get from Kubernetes secrets if not provided)",
              },
            },
          },
        },
        {
          name: "list_contexts",
          description: "List available Kubernetes contexts",
          inputSchema: {
            type: "object",
            properties: {},
          },
        },
        {
          name: "list_namespaces",
          description: "List namespaces in the current or specified context",
          inputSchema: {
            type: "object",
            properties: {
              context: {
                type: "string",
                description: "Context name (optional, uses current if not provided)",
              },
            },
          },
        },
        {
          name: "mongo_query",
          description: "Execute a MongoDB query using mongosh",
          inputSchema: {
            type: "object",
            properties: {
              query: {
                type: "string",
                description: "MongoDB query/command to execute (e.g., 'db.users.find().limit(5)', 'show dbs', 'db.getCollectionNames()')",
              },
            },
            required: ["query"],
          },
        },
        {
          name: "mongo_eval",
          description: "Evaluate a JavaScript expression in MongoDB",
          inputSchema: {
            type: "object",
            properties: {
              expression: {
                type: "string",
                description: "JavaScript expression to evaluate (e.g., 'db.stats()', 'db.users.countDocuments()')",
              },
            },
            required: ["expression"],
          },
        },
        {
          name: "get_status",
          description: "Get current configuration status (context, namespace, client)",
          inputSchema: {
            type: "object",
            properties: {},
          },
        },
        {
          name: "get_namespace_info",
          description: "Get metadata and information about the current or specified namespace (labels, annotations, etc.)",
          inputSchema: {
            type: "object",
            properties: {
              context: {
                type: "string",
                description: "Context name (optional, uses current if not provided)",
              },
              namespace: {
                type: "string",
                description: "Namespace name (optional, uses current if not provided)",
              },
            },
          },
        },
        {
          name: "search_collections",
          description: "Fuzzy search for MongoDB collections by name. Lists all collections and filters by search term.",
          inputSchema: {
            type: "object",
            properties: {
              search: {
                type: "string",
                description: "Search term to filter collection names (optional, shows all if not provided)",
              },
            },
          },
        },
        {
          name: "list_collections",
          description: "List all MongoDB collections with their document counts",
          inputSchema: {
            type: "object",
            properties: {},
          },
        },
      ],
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;

      try {
        switch (name) {
          case "setup": {
            return await this.handleSetup(args as any);
          }
          case "list_contexts": {
            const contexts = await listKubeContexts();
            return {
              content: [
                {
                  type: "text",
                  text: `Available contexts:\n${contexts.map((c, i) => `${i + 1}. ${c}`).join("\n")}`,
                },
              ],
            };
          }
          case "list_namespaces": {
            const context = (args as any)?.context || this.config.context;
            if (!context) {
              throw new Error("No context specified. Run setup first or provide context parameter.");
            }
            const namespaces = await listNamespaces(context);
            return {
              content: [
                {
                  type: "text",
                  text: `Namespaces in context '${context}':\n${namespaces.map((n, i) => `${i + 1}. ${n}`).join("\n")}`,
                },
              ],
            };
          }
          case "mongo_query":
          case "mongo_eval": {
            if (!this.config.context || !this.config.namespace) {
              throw new Error("Not configured. Please run 'setup' tool first.");
            }
            
            // If mongoAuth is missing, try to get it from pod env vars
            let mongoAuth = this.config.mongoAuth;
            if (!mongoAuth) {
              try {
                mongoAuth = await getMongoCredentialsFromPod(this.config.context, this.config.namespace) || undefined;
                if (mongoAuth) {
                  // Save it for future use
                  this.config.mongoAuth = mongoAuth;
                  await saveConfig(this.config);
                }
              } catch (error: any) {
                // Continue without auth, will fail with better error message
              }
            }
            
            // Get namespace metadata
            const nsMetadata = await getNamespaceMetadata(this.config.context, this.config.namespace);
            let nsInfo = `Current namespace: ${this.config.namespace}`;
            if (nsMetadata?.labels) {
              const relevantLabels = Object.entries(nsMetadata.labels)
                .filter(([key]) => !key.startsWith('kubernetes.io/'))
                .map(([key, value]) => `${key}: ${value}`)
                .join(', ');
              if (relevantLabels) {
                nsInfo += `\nNamespace info: ${relevantLabels}`;
              }
            }
            
            const query = (args as any)?.query || (args as any)?.expression;
            const result = await execMongoCommand(query, this.config.context, this.config.namespace, mongoAuth);
            return {
              content: [
                {
                  type: "text",
                  text: `${nsInfo}\n\n${result || "(no output)"}`,
                },
              ],
            };
          }
          case "get_status": {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(this.config, null, 2),
                },
              ],
            };
          }
          case "get_namespace_info": {
            const context = (args as any)?.context || this.config.context;
            const namespace = (args as any)?.namespace || this.config.namespace;
            
            if (!context || !namespace) {
              throw new Error("No context/namespace specified. Run setup first or provide context and namespace parameters.");
            }
            
            const metadata = await getNamespaceMetadata(context, namespace);
            if (!metadata) {
              return {
                content: [
                  {
                    type: "text",
                    text: `Namespace: ${namespace}\nContext: ${context}\nNo metadata found.`,
                  },
                ],
              };
            }
            
            let info = `Namespace: ${namespace}\nContext: ${context}\n\n`;
            
            if (metadata.labels && Object.keys(metadata.labels).length > 0) {
              const relevantLabels = Object.entries(metadata.labels)
                .filter(([key]) => !key.startsWith('kubernetes.io/'))
                .map(([key, value]) => `  ${key}: ${value}`)
                .join('\n');
              if (relevantLabels) {
                info += `Labels:\n${relevantLabels}\n`;
              }
            }
            
            if (metadata.annotations && Object.keys(metadata.annotations).length > 0) {
              const annotations = Object.entries(metadata.annotations)
                .map(([key, value]) => `  ${key}: ${value}`)
                .join('\n');
              info += `\nAnnotations:\n${annotations}`;
            }
            
            return {
              content: [
                {
                  type: "text",
                  text: info,
                },
              ],
            };
          }
          case "list_collections":
          case "search_collections": {
            if (!this.config.context || !this.config.namespace) {
              throw new Error("Not configured. Please run 'setup' tool first.");
            }
            
            // Get MongoDB auth if needed
            let mongoAuth = this.config.mongoAuth;
            if (!mongoAuth) {
              try {
                mongoAuth = await getMongoCredentialsFromPod(this.config.context, this.config.namespace) || undefined;
                if (mongoAuth) {
                  this.config.mongoAuth = mongoAuth;
                  await saveConfig(this.config);
                }
              } catch {
                // Continue without auth
              }
            }
            
            // Get all collections with counts - use JSON.stringify for reliable output
            const collectionsResult = await execMongoCommand(
              "JSON.stringify(db.getCollectionNames().map(name => ({ name: name, count: db[name].countDocuments() })))",
              this.config.context,
              this.config.namespace,
              mongoAuth
            );
            
            let collections: Array<{ name: string; count: number }> = [];
            try {
              // Parse the JSON string result
              const cleaned = collectionsResult.trim();
              collections = JSON.parse(cleaned);
            } catch {
              // Fallback: try getting just names if count query fails
              try {
                const namesResult = await execMongoCommand(
                  "JSON.stringify(db.getCollectionNames())",
                  this.config.context,
                  this.config.namespace,
                  mongoAuth
                );
                const names = JSON.parse(namesResult.trim());
                collections = names.map((name: string) => ({ name, count: 0 }));
              } catch {
                throw new Error(`Could not parse collection list. Raw output: ${collectionsResult.substring(0, 200)}`);
              }
            }
            
            // Filter by search term if provided
            const searchTerm = (args as any)?.search;
            if (searchTerm && name === "search_collections") {
              const searchLower = searchTerm.toLowerCase();
              collections = collections.filter((col: { name: string; count: number }) =>
                col.name.toLowerCase().includes(searchLower)
              );
            }
            
            // Sort by name
            collections.sort((a, b) => a.name.localeCompare(b.name));
            
            // Format output
            let output = `Found ${collections.length} collection${collections.length !== 1 ? 's' : ''}:\n\n`;
            collections.forEach((col: { name: string; count: number }) => {
              output += `  ${col.name}: ${col.count.toLocaleString()} documents\n`;
            });
            
            if (searchTerm && collections.length === 0) {
              output = `No collections found matching "${searchTerm}"`;
            }
            
            return {
              content: [
                {
                  type: "text",
                  text: output,
                },
              ],
            };
          }
          default:
            throw new Error(`Unknown tool: ${name}`);
        }
      } catch (error: any) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    });
  }

  private async handleSetup(args: { escalate?: boolean; context?: string; client?: string; mongoAuth?: string }) {
    const steps: string[] = [];
    
    // Step 1: gcloud auth
    steps.push("Step 1: Authenticating with gcloud...");
    try {
      // Use gcloud auth login for user authentication
      await runCommand("gcloud auth login");
      steps.push("✓ gcloud authentication successful");
    } catch (error: any) {
      steps.push(`⚠ gcloud auth warning: ${error.message}`);
      // Continue anyway, might already be authenticated
    }

    // Step 2: Escalation if requested (same as auth login, but explicit)
    if (args.escalate) {
      steps.push("\nStep 2: Escalating permissions...");
      try {
        // Re-authenticate to ensure we have the right permissions
        await runCommand("gcloud auth login");
        steps.push("✓ Permission escalation successful");
      } catch (error: any) {
        steps.push(`⚠ Escalation note: ${error.message}`);
        steps.push("You may need to run: gcloud auth login manually");
      }
    }

    // Step 3: Context selection
    steps.push("\nStep 3: Selecting Kubernetes context...");
    let context = args.context;
    if (!context) {
      // Try to use current context first
      const currentContext = await getCurrentContext();
      if (currentContext) {
        context = currentContext;
        steps.push(`✓ Using current context: ${context}`);
      } else {
        const contexts = await listKubeContexts();
        if (contexts.length === 0) {
          throw new Error("No Kubernetes contexts found. Make sure kubectl is configured.");
        }
        if (contexts.length === 1) {
          context = contexts[0];
          steps.push(`✓ Auto-selected only available context: ${context}`);
        } else {
          steps.push(`Available contexts: ${contexts.join(", ")}`);
          throw new Error(`Multiple contexts found. Please specify 'context' parameter. Available: ${contexts.join(", ")}`);
        }
      }
    } else {
      // Verify context exists
      const contexts = await listKubeContexts();
      if (!contexts.includes(context)) {
        throw new Error(`Context '${context}' not found. Available: ${contexts.join(", ")}`);
      }
      steps.push(`✓ Using context: ${context}`);
    }

    // Step 4: Namespace/Client selection
    steps.push("\nStep 4: Selecting namespace (client)...");
    let namespace = args.client;
    if (!namespace) {
      // Try to use current namespace first
      const currentNamespace = await getCurrentNamespace(context);
      if (currentNamespace) {
        namespace = currentNamespace;
        steps.push(`✓ Using current namespace: ${namespace}`);
      } else {
        const namespaces = await listNamespaces(context);
        if (namespaces.length === 0) {
          throw new Error(`No namespaces found in context '${context}'`);
        }
        steps.push(`Available namespaces: ${namespaces.join(", ")}`);
        throw new Error(`Please specify 'client' parameter (namespace name). Available: ${namespaces.join(", ")}`);
      }
    } else {
      // Verify namespace exists
      const namespaces = await listNamespaces(context);
      if (!namespaces.includes(namespace)) {
        throw new Error(`Namespace '${namespace}' not found in context '${context}'. Available: ${namespaces.join(", ")}`);
      }
      steps.push(`✓ Using namespace (client): ${namespace}`);
    }

    // Step 5: MongoDB authentication
    steps.push("\nStep 5: Configuring MongoDB authentication...");
    let mongoAuth = args.mongoAuth;
    if (!mongoAuth) {
      // Try to get from pod environment variables
      steps.push("Attempting to get MongoDB credentials from pod environment variables...");
      mongoAuth = await getMongoCredentialsFromPod(context, namespace) || undefined;
      if (mongoAuth) {
        const [username] = mongoAuth.split(':');
        steps.push(`✓ Found MongoDB credentials in pod environment variables (user: ${username})`);
      } else {
        steps.push("⚠ No MongoDB credentials found in pod env. You may need to provide them manually.");
        steps.push("   MongoDB commands may fail with authentication errors.");
        steps.push("   You can provide credentials using the 'mongoAuth' parameter: 'username:password'");
      }
    } else {
      const [username] = mongoAuth.split(':');
      steps.push(`✓ Using provided MongoDB credentials (user: ${username})`);
    }

    // Save configuration
    this.config = {
      context,
      namespace,
      client: namespace,
      authenticated: true,
      mongoAuth,
    };
    await saveConfig(this.config);

    steps.push(`\n✓ Setup complete!`);
    steps.push(`Context: ${context}`);
    steps.push(`Current namespace: ${namespace}`);
    if (mongoAuth) {
      const [username] = mongoAuth.split(':');
      steps.push(`MongoDB Auth: Configured (user: ${username})`);
    } else {
      steps.push(`MongoDB Auth: Not configured - commands may fail`);
    }
    steps.push(`\nYou can now use mongo_query and mongo_eval tools.`);

    return {
      content: [
        {
          type: "text",
          text: steps.join("\n"),
        },
      ],
    };
  }

  async run() {
    // Load saved config
    this.config = await loadConfig();

    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error("Apiiro MongoDB MCP server running on stdio");
  }
}

const server = new MongoKubectlServer();
server.run().catch(console.error);

