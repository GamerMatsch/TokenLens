# TokenLens

TokenLens is a Claude Code mod that shows how many tokens you have used in the current session and in total across every session on this machine. In the Code tab of Claude Code Desktop it opens a side pane with charts. In the terminal it shows the same numbers as text.

Everything runs locally. TokenLens makes no network requests, sends no telemetry and never calls the model. It reads only token counts and metadata from Claude Code's own transcript files, and never stores prompts, responses or tool output.

## by GamerMatsch / matschreal

## What it shows

- **Status line:** `Session 1.2M · All time 84.5M`, updated after every turn.
- **`/tokens` pane:**
  - **This session:** input, output, cache write, cache read and total, each with its share of the total. Also split into main agent vs. subagents and by model.
  - **All time:** the same categories, plus the number of sessions, the date of the earliest recorded usage and how many transcripts are counted. That count includes transcripts that were deleted but are still kept in the ledger.
  - **History:** today, last 7 days and last 30 days, with a daily bar chart. The chart is SVG on desktop and VS Code, and text bars in the terminal. Each bar splits cache reads (light) from everything else (solid).
  - **Top 5 projects and top 5 sessions** by total tokens.

Cache reads are always listed on their own line. They are usually the bulk of the total, because every turn re-reads the cached conversation.

## Commands

| Command | What it does |
| --- | --- |
| `/tokens` | Opens the TokenLens pane and rescans. Where no pane can be shown, it prints a text report instead. |
| `/tokens refresh` | Reads new transcript lines into the ledger and prints a text report. |
| `/tokens rebuild` | Reprocesses every transcript still on disk from the start. History from transcripts that have since been deleted is kept. |

The pane also has **Refresh** and **Rebuild** buttons.

## Installation

Requirements: Claude Code 2.1.287 or newer (Desktop 2.1.286 or newer), and Node.js 18 or newer on this machine.

### Try it for one session

```bash
claude --plugin-dir /path/to/tokenlens
```

### Install permanently (from this folder)

This folder is also a plugin marketplace (`.claude-plugin/marketplace.json`). Add it once, then install from it:

```bash
claude plugin marketplace add /path/to/tokenlens
```

```bash
claude plugin install tokenlens@tokenlens-marketplace
```

Claude Code reads the mod straight from this folder, so after you edit it, `/reload-plugins` in a session picks up the change. Sessions that the desktop app starts for its Code tab load mods that are installed at user scope. To uninstall, use `claude plugin uninstall tokenlens`, or the Installed tab of `/plugin`.

### If Node.js is not found

The desktop app can start Claude Code with a shorter `PATH` than your shell has. TokenLens tries `node` first, then `/opt/homebrew/bin/node`, `/usr/local/bin/node` and `/usr/bin/node` (on Windows: `node.exe` and `C:\Program Files\nodejs\node.exe`). If yours is somewhere else, set `TOKENLENS_NODE` to its full path, for example in the `env` block of `~/.claude/settings.json`.

## How totals are calculated

- **Source of truth:** the transcripts Claude Code writes to `~/.claude/projects/<project>/<session>.jsonl`, and to `<session>/subagents/agent-<id>.jsonl` for subagents. If `CLAUDE_CONFIG_DIR` is set, that folder is used instead of `~/.claude`. Events such as the end of a turn only trigger a rescan. The numbers always come from the transcripts, so nothing is counted twice.
- **What counts:** each `assistant` line that has `message.usage` contributes `input_tokens`, `output_tokens`, `cache_creation_input_tokens` (shown as cache write) and `cache_read_input_tokens` (cache read). **Total = input + output + cache write + cache read.** Responses with zero usage, such as synthetic messages, are skipped.
- **Deduplication:** Claude Code writes one line per content block of a response, and each of those lines repeats the full usage. TokenLens counts every API response once, keyed by `message.id`, or by `requestId` when there is no message id. The key is global across all transcripts: a resumed or forked session copies earlier responses into its own file, and those copies are not counted again.
- **Session attribution:** a response belongs to the session whose transcript recorded it first. A session's total therefore covers what that session itself used, main agent plus subagents. The session totals add up to the all-time total.
- **Days:** usage is grouped by the local calendar date of each response's timestamp, in this machine's time zone.
- **Ledger:** `~/.claude/tokenlens/ledger.json` stores aggregates per transcript file: per model, per day and per model per day, plus the byte offset already read. `seen-<n>.txt` lists the response IDs already counted. A transcript that disappears keeps its record, which is why all-time totals survive cleanup. Each scan reads only the bytes added since the last scan.
- **Robustness:**
  - The scanner streams files in 1 MiB chunks, so file size is not limited.
  - A last line without a newline is left for the next scan, while it may still be being written.
  - Malformed lines are skipped and counted.
  - A truncated or replaced transcript is read again from the start without double counting.
  - Concurrent scans from several sessions take a lock file, which is broken when its owner process has died. Every write is atomic: a temp file, then a rename.

## Limitations

- **History deleted before the first scan cannot be recovered.** TokenLens can only count transcripts that exist when it first scans them. Claude Code removes old transcripts after `cleanupPeriodDays` (30 days by default).
- **Only this machine.** Only local transcripts are counted: not other computers, claude.ai, cloud sessions or API calls made outside Claude Code.
- **Sessions that keep no transcript on this machine,** such as some remote or hosted sessions, are not counted.
- **Not cost.** Tokens are not dollars. Estimated cost is planned for a later version.
- The "This session" section counts the transcript of the session the pane belongs to. A session forked from another starts at zero, because the copied history belongs to the original session.
- In a `claude -p` run there is no pane: `/tokens` prints the text report.

## Privacy

The scanner checks each transcript line for the `"usage"` key before parsing it, and from each matching line it keeps only the response ID, model name, timestamp, working directory (used as the project name) and the four token counts. The ledger and the summary never contain message text. You can delete `~/.claude/tokenlens/` at any time. The next scan rebuilds it from the transcripts still on disk.

## Development

```text
tokenlens/
├── .claude-plugin/plugin.json        manifest
├── .claude-plugin/marketplace.json   makes this folder installable
├── hooks/hooks.json                  names the hooks module
├── hooks/register.tsx                events, /tokens, status line, scan queue
├── hooks/view.tsx                    pane drawing (SVG or text bars)
├── hooks/format.ts                   number formatting, SVG chart, text report
├── hooks/tokenlens.test.tsx          mod tests (claude plugin test)
├── scanner/tokenlens-scan.mjs        dependency-free Node scanner and ledger
├── tests/scanner.test.mjs            scanner tests (node --test)
└── types/index.d.ts                  summary types and $.state contract
```

Run the checks from this folder:

```bash
node --test tests/
```

```bash
claude plugin test .
```

```bash
claude plugin validate --strict .
```

The scanner also works on its own:

```bash
node scanner/tokenlens-scan.mjs scan --session <session-id>
```

It accepts `--root <projects dir>`, `--ledger <dir>` and `--days <n>`, and `summary` reads the ledger without scanning.

Ideas for later versions: budget warnings, estimated API cost with an editable price table, CSV/JSON export, and a GitHub-style heatmap. The ledger already keeps every token category per model per day, which those features need.
