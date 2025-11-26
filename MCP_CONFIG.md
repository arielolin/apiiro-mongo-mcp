# MCP Configuration for Cursor

To use this MCP server in Cursor, add it to your MCP configuration file.

## Configuration Location

The MCP config file is typically at:
- `~/.cursor/mcp.json` or
- `~/Library/Application Support/Cursor/User/globalStorage/mcp.json`

## Configuration

Add this to your MCP servers configuration:

```json
{
  "mcpServers": {
    "mongo-kubectl": {
      "command": "node",
      "args": ["/Users/arielolin/mongo-kubectl-mcp/dist/index.js"]
    }
  }
}
```

## Usage

1. **First time setup**: Run the `setup` tool with escalation:
   ```json
   {
     "escalate": true
   }
   ```
   This will use your current kubectl context and namespace automatically.

2. **Query MongoDB**: Use `mongo_query` or `mongo_eval` tools:
   ```json
   {
     "query": "show dbs"
   }
   ```

3. **Check status**: Use `get_status` to see current configuration

## Available Tools

- `setup` - Authenticate, escalate, and configure (uses current context/namespace by default)
- `mongo_query` - Execute MongoDB queries
- `mongo_eval` - Evaluate JavaScript expressions
- `list_contexts` - List Kubernetes contexts
- `list_namespaces` - List namespaces
- `get_status` - Get current configuration

