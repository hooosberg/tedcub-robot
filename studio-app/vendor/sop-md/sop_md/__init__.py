"""SOP.md — Zero-dependency plain-text workflow contract kernel & host adapters."""

from __future__ import annotations

from .cli import main
from .mcp import MCP_SERVER_INSTRUCTIONS, MCP_TOOLS_SPEC, cmd_mcp, handle_mcp_request
from .core import (
    CLI_VERSION,
    cmd_activate,
    cmd_backprop,
    cmd_graph,
    cmd_impact,
    cmd_init_run,
    cmd_update_run,
    cmd_sanitize,
    cmd_smell,
    cmd_trail,
    cmd_validate,
    cmd_validate_graph,
    evaluate_tool_guard,
    evaluate_trails,
    lint_trails_file,
    load_workspace,
    parse_frontmatter,
    parse_yaml_block,
    resolve_workspace_arg,
    resolve_workspace_with_source,
)

__version__ = CLI_VERSION
__all__ = [
    "__version__",
    "CLI_VERSION",
    "MCP_SERVER_INSTRUCTIONS",
    "MCP_TOOLS_SPEC",
    "cmd_activate",
    "cmd_backprop",
    "cmd_graph",
    "cmd_impact",
    "cmd_init_run",
    "cmd_update_run",
    "cmd_mcp",
    "cmd_sanitize",
    "cmd_smell",
    "cmd_trail",
    "cmd_validate",
    "cmd_validate_graph",
    "evaluate_tool_guard",
    "evaluate_trails",
    "handle_mcp_request",
    "lint_trails_file",
    "load_workspace",
    "main",
    "parse_frontmatter",
    "parse_yaml_block",
    "resolve_workspace_arg",
    "resolve_workspace_with_source",
]
