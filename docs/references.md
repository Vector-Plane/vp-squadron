# Engineering references

The project uses original code and examples. These references inform vocabulary and implementation. No affiliation is implied.

- [AGENTS.md](https://agents.md/) and [Agent Skills](https://agentskills.io/specification) for portable host instructions.
- [GitHub Spec Kit](https://github.com/github/spec-kit) and [spec-driven development](https://blog.github.com/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/) for structured delivery.
- [Building effective agents](https://www.anthropic.com/research/building-effective-agents) and [Temporal](https://docs.temporal.io/temporal) for evaluator workflows and durable history.
- [C4](https://c4model.com/diagrams) and [MADR](https://adr.github.io/madr/) for architecture and decisions.
- [Tree-sitter](https://tree-sitter.github.io/tree-sitter/) for incremental parsing concepts. This runtime uses the [TypeScript compiler API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API).
- [Principles of Chaos Engineering](https://principlesofchaos.org/) for controlled experiments.
- [Node releases](https://nodejs.org/en/about/previous-releases), [Node SQLite](https://nodejs.org/api/sqlite.html), [SQLite transactions](https://www.sqlite.org/lang_transaction.html) and [Node HTTP](https://nodejs.org/api/http.html) for local execution.
- [YAML document parsing](https://eemeli.org/yaml/), [Ajv validation](https://ajv.js.org/guide/getting-started.html) and [Axios configuration](https://axios-http.com/docs/req_config) for input safety and observations.

## Project Foundry and Documentation Intelligence

- [Backstage Software Templates](https://backstage.io/docs/features/software-templates/) informed reviewable template inputs.
- [Backstage Software Catalog](https://backstage.io/docs/features/software-catalog/) informed component ownership records.
- [Copier updates](https://copier.readthedocs.io/en/stable/updating/) informed baseline and local change comparisons.
- [GitHub dependency graph ecosystems](https://docs.github.com/en/code-security/reference/supply-chain-security/dependency-graph-supported-package-ecosystems) informed ecosystem-specific evidence handling.
- [Flutter architecture](https://docs.flutter.dev/app-architecture/guide) informed the app boundary discussion.
- [Context7 overview](https://github.com/upstash/context7/blob/master/docs/overview.mdx) informed the optional service boundary.
- [llms.txt proposal](https://llmstxt.org/) informed the distinction between discovery hints and trusted sources.
- [npm lockfile format](https://docs.npmjs.com/cli/v11/configuring-npm/package-lock-json/) informed lock locations and package identity.
- [Node 24 HTTPS](https://nodejs.org/docs/latest-v24.x/api/https.html) informed the bounded publisher adapter.

## Governance and interoperability

These references informed design and compatibility review. A listed interface carries no claim of authorization, certification or installed support.

- [Agent Skills format](https://agentskills.io/specification)
- [Repository instructions](https://agents.md/)
- [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/)
- [Git trailer parser](https://git-scm.com/docs/git-interpret-trailers)
- [Git diff](https://git-scm.com/docs/git-diff)
- [OPA decision logs](https://www.openpolicyagent.org/docs/management-decision-logs)
- [SLSA specification](https://slsa.dev/spec/)
- [OpenTelemetry signals](https://opentelemetry.io/docs/concepts/signals/)
- [CycloneDX JSON 1.6](https://cyclonedx.org/docs/1.6/json/)
- [MCP transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
- [MCP lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)
- [MCP tools](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)
- [ACP architecture](https://agentclientprotocol.com/get-started/architecture)
- [Hermes reference address (redirect, no integration inferred)](https://hermes-agent.nousresearch.com/)
- [VS Code language model tools](https://code.visualstudio.com/api/extension-guides/ai/tools)
- [Claude skills](https://code.claude.com/docs/en/skills)
- [Cursor CLI announcement (historical)](https://cursor.com/blog/cli)
- [Node 24 HTTP](https://nodejs.org/docs/latest-v24.x/api/http.html)
- [OWASP CSRF defenses](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)

## Distribution and participation

- [XDG directory specification](https://specifications.freedesktop.org/basedir/latest/) and [Twelve-Factor configuration](https://www.12factor.net/config) informed separation of user preferences from project history.
- [Node terminal streams](https://nodejs.org/api/tty.html), [readline](https://nodejs.org/api/readline.html) and [filesystem operations](https://nodejs.org/docs/latest-v24.x/api/fs.html) informed local diagnostics and prompts. Runtime evidence is scoped to Node 24.22.2.
- [npm ci](https://docs.npmjs.com/cli/v11/commands/npm-ci/) and [npm pack](https://docs.npmjs.com/cli/v11/commands/npm-pack/) describe the install and package interfaces.
- [GitHub community files](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/creating-a-default-community-health-file) and [security reporting](https://docs.github.com/en/code-security/getting-started/adding-a-security-policy-to-your-repository) informed the community guides.
- [Node.js](https://github.com/nodejs/node/blob/main/LICENSE), [VS Code](https://github.com/microsoft/vscode/blob/main/LICENSE.txt) and [Express](https://github.com/expressjs/express/blob/master/LICENSE) illustrate different contact conventions. Our terms are project-specific. See the [Open Source Definition](https://opensource.org/osd) for the redistribution distinction.
