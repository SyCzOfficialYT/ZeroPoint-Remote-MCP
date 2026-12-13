# Remote Desktop Commander compatibility matrix

Reference: https://github.com/desktop-commander/remote-desktop-commander/blob/main/README.md
Local engine: @wonderwhy-er/desktop-commander 0.3.6 (MIT). No vendor remote service calls are required by the ZeroPoint relay. Names below refer to upstream local tool names; the gateway prefixes them with the enrolled device ID and two underscores.

| Remote feature | ZeroPoint equivalent | Verification |
|---|---|---|
| Read files | read_file, read_multiple_files | Local fixture CI |
| Write files | write_file | Extended fixture CI |
| Edit block | edit_block | Extended fixture CI |
| Directory listing / creation | list_directory, create_directory | Extended fixture CI |
| Move / rename | move_file | Extended fixture CI |
| File metadata | get_file_info | Extended fixture CI |
| Search files / contents | start_search, get_more_search_results, stop_search, list_searches | Discovery; functional search not verified |
| Terminal | start_process | Fixed benign CI command |
| Interactive terminal | interact_with_process, read_process_output | Bounded stdin/output fixture CI added; pending |
| Process management | list_sessions, list_processes, force_terminate, kill_process | Listing CI passed; session cleanup tested as part of stdin fixture (pending) |
| PDF | read_file, write_pdf | Not verified |
| Excel / Word | read_file, write_file, edit_block | Not verified |
| Paired devices | list_paired_devices, dashboard | Mock relay and enrollment CI |
| Revoke device | Dashboard admin action | Managed-device revocation CI |
| Ping device | ping_device, WebSocket heartbeat | Mock relay CI; no OS command executed |
| Shutdown agent | Stop agent locally | Remote shutdown tool absent |
| Configuration | Upstream get_config, set_config_value (if explicitly enabled) | Not verified |
| Usage statistics | Owner dashboard, upstream local stats | Optional persistent aggregate metrics; CI pending |
| Account / prompt library / feedback | No exact equivalent | Gap |

The relay does not bypass local engine review, configuration or OS permissions. Tool discovery is dynamic, not a promise that every upstream capability is supported on every device. MCP UI resources and prompts are not forwarded, only tools. Tool names differ from the vendor remote service. Native dependencies, platform behavior and real client connection require separate testing. The CI fixture test executes only an explicitly defined benign command and uses a disposable temporary directory.

Full equivalence cannot be claimed until all relevant cases pass, including the extended HTTPS and interactive tests (CI pending), document formats and OAuth client authorization. The earlier real-agent WSS read/reconnect test passed in CI run 49152552901.
