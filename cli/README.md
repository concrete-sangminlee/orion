# Orion CLI

Source of the `orion` command-line tool (71 commands).

The full command reference, global flags and configuration live in the
[CLI Commands section of the main README](../README.md#cli-commands).

## Build and run from source

```bash
npm run cli:build
node dist-cli/index.mjs --help
```

## Layout

- `index.ts`: entry point; every command is registered here and loads its
  module from `commands/` lazily.
- `commands/`: one file per command.
- `ai-client.ts`: Anthropic, OpenAI and Ollama providers.
- `utils.ts`: reads `~/.orion/config.json` (`orion config` edits it).
- `__tests__/`: CLI tests (`npm run test:cli`).
