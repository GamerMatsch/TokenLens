# TokenLens
## by GamerMatsch / matschreal

TokenLens is a Claude Code mod that shows how many tokens you have used in the current session and in total across every session on this machine. In the Code tab of Claude Code Desktop it opens a side pane with a monochrome activity grid, in the style of a GitHub contribution graph. In the terminal it shows the same grid in shade characters.

Everything runs locally. TokenLens makes no network requests, sends no telemetry and never calls the model. It reads only token counts and metadata from Claude Code's own transcript files, and never stores prompts, responses or tool output.


## What it shows

- **Status line:** `Session 1.2M · All time 84.5M`, updated after every turn.
- **`/tokens` pane:** four range buttons, **Session**, **7 Days**, **30 Days** and **All Time** (hotkeys 1–4 while the pane has the keyboard). The active one is drawn as the primary button and marked with `●`. Everything below the buttons follows the selected range:
  - **Headline:** for example `12,482,913 tokens in the last 30 days`.
  - **Activity grid:**

    | Range | Columns | Rows | One cell |
    | --- | --- | --- | --- |
    | Session | 24 hours | six 10-minute rows per active day, newest day first, at most 7 days | 10 minutes |
    | 7 Days | 24 hours | one row per day | 1 hour |
    | 30 Days | calendar weeks | Sunday to Saturday | 1 day (larger cells) |
    | All Time | the 53 weeks of one year, with month labels | Sunday to Saturday | 1 day |

    All Time has one button per year with data, starting on the current year. Its headline (`326M tokens in 2026`) and grid cover that year. The categories, stats and lists below stay all time and are labeled that way.
  - **Categories:** input, output, cache write, cache read and total, each with its share.
  - **Activity:** active days, busiest day and average per active day.
  - **By model**, and **main agent vs. subagents**.
  - **Top 5 sessions and top 5 projects** (not for Session).

The selected range is remembered across sessions. Switching ranges is instant: it never scans or calls the model.

**The grid** is strictly monochrome: five gray levels, from empty to the busiest cells. The levels come from the quartiles of the non-zero cells in the grid you are looking at, so one huge day does not flatten all the others. Intensity is based on total tokens.

- **Desktop:** hover a cell for its date, time slot, total and cache read.
- **Surfaces without hover (VS Code, mobile, terminal):** the totals are written out as text: per day next to the hour rows, per week or per month under the calendars.
- **Terminal:** shade characters (`· ░ ▒ ▓ █`). A narrow pane switches to 2-hour columns or shows only the most recent weeks, with a note saying so.
- **Size:** the grid fits the pane width.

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
- **Days and hours:** each response is stored in a 10-minute UTC bucket. Local days and hours are worked out only when the summary is built, in this machine's time zone, so DST changes come out right: the skipped hour stays empty and the repeated hour holds both. Day totals use the local calendar date of each response's timestamp.
- **Ledger (v2):** `~/.claude/tokenlens/ledger.json` stores aggregates per transcript file: per model, per day, per model per day, the 10-minute buckets, plus the byte offset already read. `seen-<n>.txt` lists the response IDs already counted. A transcript that disappears keeps its record, which is why all-time totals survive cleanup. Each scan reads only the bytes added since the last scan.
- **Upgrading from 0.1:** the first scan after the update migrates the ledger from v1 to v2:
  1. It copies `ledger.json` and `seen-<n>.txt` unchanged into `~/.claude/tokenlens/backup-v1-<time>/`.
  2. It reads each transcript that still exists again, up to where 0.1 had counted it, to fill the 10-minute buckets. A response goes into the buckets only if the seen list says that transcript owns it, so nothing is counted twice.
  3. Transcripts that have been deleted since keep their day-level totals. They count in every total and in the day grids, but have no hourly detail. Where that affects the Session or 7 Days grid, a note under the grid says how many tokens it leaves out.

  Existing totals are never recalculated, only buckets are added. The new ledger is written in one atomic rename, so an interrupted migration leaves v1 untouched and simply runs again. Several sessions starting at once wait on the lock, and only the first migrates.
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
- **Hotkeys 1–4** work while the pane has the keyboard (click into it, or ctrl+x tab), not from the prompt.
- **Theme:** Claude Code tells a mod nothing about light or dark mode. The grid follows the `prefers-color-scheme` of the surface that draws it, and falls back to one neutral gray at rising opacity, readable on both.
- **Sessions still on 0.1:** another open session that still runs TokenLens 0.1 shows a "ledger version 2" error until it reloads the mod.
- In time zones whose offset is not a multiple of 10 minutes (such as UTC+5:45), a 10-minute bucket can straddle a local hour boundary. A response then lands in the hour of the bucket's start.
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
├── hooks/view.tsx                    pane drawing: range buttons, grid, sections
├── hooks/format.ts                   numbers, dates, SVG and text grids, text report
├── hooks/tokenlens.test.tsx          mod tests (claude plugin test)
├── scanner/tokenlens-scan.mjs        dependency-free Node scanner, ledger and migration
├── tests/scanner.test.mjs            scanner tests (node --test)
├── tests/dst.test.mjs                DST change days (runs in America/New_York)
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

It accepts `--root <projects dir>` and `--ledger <dir>`. `summary` reads the ledger without scanning and never writes, not even to migrate a v1 ledger. To try the migration on a copy of your real ledger, never the original, copy `~/.claude/tokenlens` somewhere else and pass that folder as `--ledger`.

The summary hands the pane ready-to-draw data for all four ranges, under `ranges`: per range the category totals, models, the main/subagent split, stats, top lists, grid cells with their levels, and notes. The pane only draws it.

Ideas for later versions: budget warnings, estimated API cost with an editable price table, and CSV/JSON export. The ledger already keeps every token category per model per day and per 10 minutes, which those features need.


## Use of AI
This is my first Claude Code plugin project. At first, it was just a stupid idea that I wanted to try out with Claude Code, so I vibe-coded almost the entire project.
Now I actually see potential in it, so maybe I'll try to code the next version all by myself.