# dsh-share

[简体中文](./README.md) | English

Export selected DSH Q&As as Markdown or a standalone HTML file.

Multi-select Q&As with the same interaction and experience as the DeepSeek web app.

![dsh-share multi-turn Q&A selection](./assets/readme/share-selection.en.webp)

## Features

- Enters Q&A selection from the top-right action, with all groups selected by default
- The share action below any turn opens the same selection mode with only that Q&A preselected
- Shows linked checkboxes beside both the question and answer, lets you click content to select a group, and supports non-contiguous selection
- Selected checkboxes show a checkmark and the whole Q&A group gets a tinted background; the X button at the far right exits selection
- Keeps each checkbox fixed at the start of its question or answer instead of drifting into the middle of long content
- Click the Markdown or HTML button at the right of the bottom bar to export that format directly
- Downloads use `dsh-conversation title`; invalid filename characters are sanitized, long titles are shortened, and a timestamp is used when no title is available
- HTML uses a lightweight conversation layout, user bubbles, and core official Markdown styling, preserving available theme color snapshots. Text, code, and tables work offline; images and emoji are embedded where possible, with placeholders for unavailable images. Host scripts, interactive controls, and internal identifiers are excluded. Non-raster images such as SVG are not embedded
- Preserves Markdown, code blocks, tables, images, and tool call summaries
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

The development baseline is `@deepseek-ai/dsh 0.3.0-alpha.1`, with compatibility declared by `engines.dsh: ^0.3.0-alpha.1` and a runtime dependency range of `^0.3.0-alpha.1`. Share actions use the official `conversation.chat.assistant-actions` and `conversation.session.header.utilities` slots, and do not scan or modify the action bar DOM. Selection mode adds checkboxes through `data-chat-flow-kind` and other stable `data-*` attributes, and does not depend on CSS Module class names; changes to the conversation structure may require a plugin update.

## Known limitations

- Unreadable remote resources are replaced with transparent placeholders.
- Only fully loaded Q&As can be selected. Scroll upward first to load older content.

## License

Licensed under the [MIT License](LICENSE). Licenses for dependencies bundled into the browser build are listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

## Links

Available on the [dshfind.com](https://dshfind.com) DSH plugin marketplace.
