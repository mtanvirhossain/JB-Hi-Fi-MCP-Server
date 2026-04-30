- [x] Verify that the copilot-instructions.md file in the .github directory is created.
- [x] Clarify Project Requirements
- [x] Scaffold the Project
- [x] Customize the Project
- [x] Install Required Extensions (none needed for this TypeScript workspace)
- [x] Compile the Project
- [x] Create and Run Task
- [x] Launch the Project (skipped until debug confirmation is requested)
- [x] Ensure Documentation is Complete

## Workspace Notes
- Project type: secure TypeScript MCP server for QA and release automation.
- Primary SDK references:
  - https://github.com/modelcontextprotocol/typescript-sdk
  - https://modelcontextprotocol.github.io/typescript-sdk/
  - https://modelcontextprotocol.io/docs
- Keep the server read-only by default.
- Use stderr only for logs in stdio mode.
- Prefer service accounts, read-only scopes, host allowlists, and masked secrets.
