# Contributing to REW MCP Server

Thank you for your interest in contributing! This document provides guidelines and information about contributing to this project.

## Code of Conduct

This project adheres to the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md). By participating, you are expected to uphold this code.

## How Can I Contribute?

### Reporting Bugs

Before creating bug reports, please check existing issues to avoid duplicates. When you create a bug report, include as many details as possible:

- **Use a clear and descriptive title**
- **Describe the exact steps to reproduce the problem**
- **Provide specific examples** (measurement files, configuration, etc.)
- **Describe the behavior you observed and what you expected**
- **Include your environment** (Node.js version, OS, REW version)

### Suggesting Enhancements

Enhancement suggestions are tracked as GitHub issues. When creating an enhancement suggestion:

- **Use a clear and descriptive title**
- **Provide a detailed description of the proposed functionality**
- **Explain why this enhancement would be useful**
- **List any alternative solutions you've considered**

### Pull Requests

1. **Fork the repository** and create your branch from `main`
2. **Install dependencies**: `npm install`
3. **Make your changes** with clear, descriptive commits
4. **Add tests** for any new functionality
5. **Ensure tests pass**: `npm test`
6. **Ensure the build passes**: `npm run build`
7. **Update documentation** if needed
8. **Submit a pull request**

## Development Setup

```bash
# Clone your fork
git clone https://github.com/YOUR_USERNAME/rew-mcp.git
cd rew-mcp

# Install dependencies
npm install

# Build
npm run build

# Run tests
npm test

# Run tests with coverage
npm run test:coverage

# Watch mode for development
npm run dev
```

## Project Structure

```
rew-mcp/
├── src/
│   ├── index.ts              # Server entry point
│   ├── api/                   # REW API client
│   ├── tools/                 # MCP tool handlers
│   ├── analysis/              # Analysis algorithms
│   ├── interpretation/        # Plain language interpretation
│   ├── optimization/          # Placement recommendations
│   ├── session/               # Session state management
│   ├── prompts/               # MCP prompt definitions
│   ├── resources/             # MCP resource handlers
│   └── store/                 # Data storage
├── docs/                      # Documentation
└── src/**/*.test.ts           # Test files are co-located with source
```

## Coding Standards

### TypeScript

- Use TypeScript strict mode
- Prefer explicit types over `any`
- Use Zod for runtime validation
- Export types from dedicated files

### Testing

- Write tests for all new functionality
- Use Vitest for testing
- Use MSW for HTTP mocking
- Co-locate test files with source (`*.test.ts`)

### Commits

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: add new analysis feature
fix: handle edge case in room mode detection
docs: update API documentation
test: add tests for optimization module
refactor: simplify session state management
chore: update dependencies
```

### Code Style

- Use ESLint configuration provided
- Run `npm run lint:fix` before committing
- Keep functions small and focused
- Add JSDoc comments for public APIs

## Testing

```bash
# Run all tests
npm test

# Run tests in watch mode
npm run test:watch

# Run with coverage
npm run test:coverage

# Run specific test file
npm test -- src/analysis/room-modes.test.ts
```

### Live test against a running REW

`src/behaviour-tests/rew-connection/live-rew.live.test.ts` checks the REW client and the `rew_api_*` tools against a real REW. It is opt-in: `vitest.config.ts` excludes `*.live.test.ts`, so `npm test` and CI never run it, and it has its own config (`vitest.live.config.ts`).

Open REW, start its API (Preferences → API → Start), then:

```bash
# Read-only: connect, version, the measurement list, one measurement's
# summary, frequency response and impulse response, and the audio,
# generator and measure settings
REW_LIVE_TEST=1 npm run test:live

# Also plays sound and changes REW (see below)
REW_LIVE_TEST=1 REW_ALLOW_AUDIO=1 npm run test:live
```

| Variable | Allows |
| --- | --- |
| `REW_LIVE_TEST=1` | Any connection to REW. Without it the test skips and opens no connection. Only GET requests to `http://127.0.0.1:<port>` are sent: every other method or host fails the test before the request leaves. At the end it checks that REW holds the same measurements as at the start. |
| `REW_ALLOW_AUDIO=1` (with `REW_LIVE_TEST=1`) | Requests that play sound or change REW. The test plays pink noise at −40 dBFS for two seconds through the generator, runs one sweep at −30 dBFS through `rew_api_measure`, deletes the measurement the sweep made, and restores the generator signal and level and the measure level and sweep settings. Turn speakers down and check the output device first. A refusal prints REW's own text. |
| `REW_LIVE_PORT` | REW's API port, if not 4735. The host is always `127.0.0.1`. |

When REW is not reachable the test prints so and skips. Output names measurements by count and index only; it never prints titles, notes or data, but do not paste output into issues without reading it.

## Documentation

- Update README.md for user-facing changes
- Update relevant docs/ files for API changes
- Add JSDoc comments for new public functions
- Include code examples where helpful

## Review Process

1. All submissions require review
2. Maintainers will review for:
   - Code quality and style
   - Test coverage
   - Documentation
   - Breaking changes
3. Address review feedback
4. Maintainers will merge when ready

## Questions?

Feel free to open an issue for questions about contributing.

---

Thank you for contributing!
