# dsh-share

[简体中文](./README.md) | English

Export selected DSH Q&As as Markdown, a standalone HTML file, or an image.

Multi-select follows the selection pattern of the DeepSeek web app.

![dsh-share multi-turn Q&A selection](./assets/readme/share-selection.en.webp)

## Features

- Enters Q&A selection from the top-right action, with everything selected by default
- The share action below any turn opens the same selection mode with only that Q&A preselected
- Shows independent checkboxes beside the question and answer, lets you select or clear each side separately, and supports non-contiguous selection
- Selected checkboxes show a checkmark and each selected question or answer gets its own tinted background; the X button at the far right exits selection
- Keeps each checkbox fixed at the start of its question or answer instead of drifting into the middle of long content
- Click the Markdown, HTML, or Image button at the right of the bottom bar to export that format directly; a successful export exits selection automatically
- Downloads use `dsh-conversation title`; invalid filename characters are sanitized, long titles are shortened, and a timestamp is used when no title is available
- HTML is a faithful archive built from the same DOM and the same host stylesheets as the live page: hashed class names, cascade order, theme attributes, and inline variables are preserved; fonts, icons, and images are embedded as data URIs for offline reading. Host scripts and executable nodes are excluded. Failed embeds leave a visible placeholder and a counted notice
- Images are rendered by a real Chromium on the Host from the same archive page, sharing the same styling as HTML; no browser permission, sharing picker, or viewport-bound stitching is needed, and resolution is configurable
- A full-conversation export loads older history page by page, expands folded middles, and completes code highlighting before capture; a single-turn entry does not load history
- Markdown is generated from the session log source text, preserving Markdown, code blocks, tables, and tool call summaries without style reconstruction
- Hides reasoning and tool calls by default, leaving only the question and final answer; uncheck the option in the bottom bar to include them

Performance: Everyday chat keeps only the lightweight share actions. Selection processing and export start only when sharing.

## Quick installation

Add the plugin to the Web Profile with the DSH CLI, then restart `dsh web`:

```sh
dsh plugin --profile web add dsh-share
```

## Other installation methods

Install a specific GitHub version:

```sh
dsh plugin --profile web add github:hellodigua/dsh-share#vX.Y.Z
```

Install from a local checkout:

```sh
dsh plugin --profile web add /absolute/path/to/dsh-share
```

After changing the source, run `corepack pnpm build`, then refresh the plugin with `dsh plugin --profile web add --force /absolute/path/to/dsh-share`.

## Development

You can install dependencies, run tests, and build the project without a local DSH checkout:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
```

Run the full check with one command:

```sh
corepack pnpm verify
```

DSH loads the files in `lib/` directly, so they must be committed with the source. After changing `src/`, rebuild and make sure `lib/` is up to date.

Run `corepack pnpm release:check` before a release. See [RELEASING.md](https://github.com/hellodigua/dsh-share/blob/main/RELEASING.md) for the GitHub-to-npm automation contract.

## Compatibility

The development baseline is `@deepseek-ai/dsh 0.4.0-alpha.1`, with compatibility declared by `engines.dsh: ^0.4.0-alpha.1` and a runtime dependency range of `^0.4.0-alpha.1`. Share actions use the official `conversation.chat.assistant-actions` and `conversation.session.header.utilities` slots, and do not scan or modify the action bar DOM. Selection mode adds checkboxes through `data-chat-flow-kind` and other stable `data-*` attributes; exports reuse the host CSS Module class names and runtime stylesheets, so they are tied to the current build and may need an update when the conversation structure changes.

## Known limitations

- Font, icon, and image embedding has budgets (8MB per resource, 32MB total, 100 items, 30s overall). Over-budget or failed embeds get a visible placeholder instead of being silently skipped.
- Image export needs a usable Chromium and its runtime libraries on the Host (defaults probe `~/.cache/ms-playwright` and `~/.dsh/tools/chromium-libs`; both are overridable through plugin Config in `cordis.patch.yml`). Missing renderers and timeouts fail explicitly.
- The image and the exported HTML are rendered by the same engine on the same Host, so they agree. Body text uses the host system font stack, so pixel-identity with the user's own screen is not promised.
- Very long conversations hit Chromium's ~32768 device-pixel edge limit; that fails explicitly and suggests the archive HTML instead.
- The archive reuses the host font stack, so glyph shapes and widths cannot be pixel-identical to the user's screen on another machine.
- Newly loaded turns are not added automatically to a manually adjusted selection; when the sessions service is unavailable, export falls back to the loaded range.
- Once code highlighting is triggered for capture, the host view does not revert it (content is unchanged; this is a one-way upgrade).

## License

Licensed under the [MIT License](LICENSE). Licenses for dependencies bundled into the browser build are listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## Links

Available on the [dshfind.com](https://dshfind.com) DSH plugin marketplace.
