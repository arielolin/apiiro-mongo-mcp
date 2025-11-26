# Claude Desktop MCP Setup Troubleshooting

## ✅ Verified Working
- ✅ MCP server responds correctly to protocol
- ✅ Config file is valid JSON
- ✅ Server path is correct
- ✅ Node path is correct
- ✅ All 6 tools are available: setup, list_contexts, list_namespaces, mongo_query, mongo_eval, get_status

## Current Config Location
```
~/Library/Application Support/Claude/claude_desktop_config.json
```

## Current Config
```json
{
  "mcpServers": {
    "google-maps": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "GOOGLE_MAPS_API_KEY", "mcp/google-maps"],
      "env": {
        "GOOGLE_MAPS_API_KEY": "AIzaSyCPMJYKOV63-YaOZbDs-JOm3Rae1rCgHKU"
      }
    },
    "mongo-kubectl": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/Users/arielolin/mongo-kubectl-mcp/dist/index.js"]
    }
  }
}
```

## Troubleshooting Steps

### 1. Verify Claude Desktop Version
- Make sure you're on the latest version of Claude Desktop
- MCP support was added in recent versions
- Check: Help → About Claude Desktop

### 2. Full Restart (Not Just Reload)
- **Quit completely**: Cmd+Q (don't just close the window)
- Wait 5 seconds
- Reopen Claude Desktop
- MCP servers only load on startup

### 3. Check Claude Desktop Logs
Open Console.app and search for:
- "mongo-kubectl"
- "MCP"
- "error"

Look for any errors related to starting the MCP server.

### 4. Test Server Manually
Run this to verify the server works:
```bash
/Users/arielolin/mongo-kubectl-mcp/test-mcp.sh
```

### 5. Verify File Permissions
```bash
ls -la /Users/arielolin/mongo-kubectl-mcp/dist/index.js
ls -la /opt/homebrew/bin/node
```
Both should be readable and executable.

### 6. Try Alternative Config Format
Some versions might need `env` or different structure. Try:
```json
{
  "mcpServers": {
    "mongo-kubectl": {
      "command": "/opt/homebrew/bin/node",
      "args": ["/Users/arielolin/mongo-kubectl-mcp/dist/index.js"],
      "env": {}
    }
  }
}
```

### 7. Check if Other MCP Servers Work
Your `google-maps` server should also be visible. If that doesn't work either, it's a Claude Desktop issue, not our server.

### 8. Verify Config File is Being Read
- Make a small change to the config (add a comment in JSON won't work, but change a value)
- Restart Claude Desktop
- See if the change is reflected

### 9. Alternative: Use npx
Try using npx instead of direct node path:
```json
{
  "mcpServers": {
    "mongo-kubectl": {
      "command": "npx",
      "args": ["-y", "node", "/Users/arielolin/mongo-kubectl-mcp/dist/index.js"]
    }
  }
}
```

## Expected Behavior
After restarting Claude Desktop, you should be able to:
1. Ask: "What MCP tools are available?"
2. See tools like: setup, mongo_query, mongo_eval, etc.
3. Use: "Use the setup tool to configure MongoDB access"

## If Still Not Working
1. Check Claude Desktop version (needs to support MCP)
2. Check Console.app for errors
3. Try removing google-maps temporarily to isolate the issue
4. Verify the server starts correctly: `node /Users/arielolin/mongo-kubectl-mcp/dist/index.js` (should print "MongoDB kubectl MCP server running on stdio")

