# Workspace limits

Set ZP_WORKSPACE_LIMITS to a JSON object in the environment of the Node process that calls createWorkspace. For example, the following value raises file size to 1 MiB and allows deeper paths.

```json
{"maxFileBytes":1048576,"maxPathLength":2048,"maxSegments":48,"maxSegmentLength":255,"maxReadFiles":12,"maxEdits":32}
```

For programmatic use, createWorkspace(root, {writable: true, limits: {maxResults: 500}}) uses the explicit object in place of the environment. Pass an empty object to use built-in defaults. Each workspace takes its own snapshot at creation. Use workspace_info to inspect the effective limits. MCP calls cannot change them.

| Option | Default | Scope |
| --- | ---: | --- |
| maxFileBytes | 262144 | UTF-8 bytes per file, including worker reads |
| maxPathLength | 512 | Relative path in UTF-16 code units |
| maxSegments | 24 | Components per relative path |
| maxSegmentLength | 128 | UTF-16 code units per component |
| maxTreeDepth | 8 | Requested directory tree depth |
| maxResults | 200 | Directory page, tree or foreground search |
| maxVisits | 2000 | Foreground search entries |
| maxSearchBytes | 8388608 | Foreground content search |
| maxWorkerResults | 1000 | Results per background job |
| maxWorkerVisits | 20000 | Entries per background job |
| maxWorkerBytes | 67108864 | Background content search |
| maxConcurrentSearches | 2 | Running background jobs |
| searchHistory | 8 | Retained jobs including running jobs |
| searchTimeoutMs | 30000 | Deadline per background job in milliseconds |
| maxReadFiles | 8 | Files in one read_multiple_files request |
| maxEdits | 16 | Ordered edits per apply_text_edits call |

Values must be integers between 1 and 2147483647. Unknown keys and invalid values fail initialization. Omitted history grows to cover concurrency. Explicit history must cover concurrency. Size budgets apply to whole files. A file exceeding the remaining search budget is skipped and the search marked truncated.

Choose limits to fit available memory, especially for concurrent workers, multi-file reads and retained results. Operating system path rules, transport message sizes and the authorized workspace root still apply. Read-only mode, link checks and revision checks remain in force.
