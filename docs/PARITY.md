# Native ZeroPoint capability matrix

The default agent is the native, scoped workspace launcher. Other capabilities are available through separately configured ZeroPoint agents and policies. Device tools are prefixed with the enrolled device ID and two underscores.

| Capability | Native tools or backend |
|---|---|
| Read files and metadata | read_file, read_multiple_files, get_file_info |
| Scoped mutations | write_file, replace_file, apply_text_edits, move_text_file, create_directory |
| Search and directory traversal | start_search, get_more_search_results, stop_search, list_searches, list_directory_tree |
| Fixed diagnostics and interactive fixtures | start_process, read_process_output, interact_with_process, terminate_process, list_sessions |
| Native desktop and administrative jobs | Explicit admin-agent policy; platform-dependent |
| PDF, Word, Excel | Isolated document agent with bounded round trips and revision-checked edits |
| Paired device status and revocation | list_paired_devices, ping_device, owner dashboard |
| EVE H3X integration | Fixed profile and desktop dispatcher; see integrations/eve/README.md |

The native catalog differs from the retired local stdio engine. Absolute-path and legacy document/terminal argument contracts are not interchangeable. The native workspace uses relative paths and revision checks, and document parsing uses a separate isolated worker. The default launcher intersects its explicitly enabled native mode with the local tool allowlist; it cannot expose arbitrary system execution. No generalized platform parity or full production verification is assumed.
