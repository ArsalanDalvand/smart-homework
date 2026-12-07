# Optimized VS Code Python Workspace (`smart-homework`)

Derived from `prairielearn/workspace-vscode-python:latest` for 60 concurrent students in IUST Programming Fundamentals (`IUST-BP`):

- Enables `files.autoSave` (`afterDelay`, 1500ms) so students never submit unsaved empty files and server-side code evolution snapshots capture real progress.
- Disables Minimap, Git polling, Telemetry, Update checks, and Extensions Marketplace (`EXTENSIONS_GALLERY={}`) to minimize RAM/CPU footprint per container and prevent installing AI extensions.

## Build on CT 192

```bash
cd /opt/smart-homework/workspaces/vscode-python-iust
docker build -t prairielearn/workspace-vscode-python:latest .
```
