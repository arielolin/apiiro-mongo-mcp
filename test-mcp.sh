#!/bin/bash
# Test script to verify MCP server works correctly

echo "Testing MCP server initialization..."
echo '{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "test", "version": "1.0"}}}' | /opt/homebrew/bin/node /Users/arielolin/mongo-kubectl-mcp/dist/index.js 2>&1 | grep -v "MongoDB kubectl"

echo ""
echo "Testing tools/list..."
(echo '{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "test", "version": "1.0"}}}'; sleep 0.2; echo '{"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}') | /opt/homebrew/bin/node /Users/arielolin/mongo-kubectl-mcp/dist/index.js 2>&1 | grep -E '"name"|"description"' | head -10

