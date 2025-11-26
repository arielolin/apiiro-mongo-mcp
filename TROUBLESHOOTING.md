# Troubleshooting

## Claude Desktop Not Seeing MCP Server

If Claude Desktop doesn't show the MongoDB kubectl tools:

1. **Restart Claude Desktop completely** - Quit and reopen the app
2. **Check the config file** - Verify it's at:
   ```
   ~/Library/Application Support/Claude/claude_desktop_config.json
   ```
3. **Verify JSON is valid**:
   ```bash
   python3 -m json.tool ~/Library/Application\ Support/Claude/claude_desktop_config.json
   ```
4. **Test the server manually**:
   ```bash
   echo '{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "test", "version": "1.0"}}}' | node /Users/arielolin/mongo-kubectl-mcp/dist/index.js
   ```
   Should return a JSON response with server info.

5. **Check Claude Desktop logs** - Look for MCP-related errors in:
   - Console.app (search for "Claude")
   - Or check: `~/Library/Logs/Claude/`

6. **Verify node path** - Make sure node is at `/opt/homebrew/bin/node`:
   ```bash
   which node
   ```

## Common Issues

### "Command not found"
- Use full path to node: `/opt/homebrew/bin/node`
- Or ensure node is in your PATH

### Server crashes on startup
- Check that all dependencies are installed: `npm install`
- Verify the build: `npm run build`
- Check file permissions: `chmod +x dist/index.js`

### Tools not appearing
- Restart Claude Desktop
- Check config file syntax
- Verify server responds to MCP protocol (use test command above)

