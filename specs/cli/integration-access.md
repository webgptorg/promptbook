# Integration access from the CLI

[Wallet](wallet.md) · [Project encryption](project-encryption.md) · [USE MCP](../book-language/commitments/use-mcp.md) · [SKILL](../book-language/commitments/skill.md)

Run `ptbk integration` in a running project's directory. The CLI uses the authenticated local control channel. The Tools tile and `ptbk status` point to `ptbk integration list` for pending decisions. The list shows source definitions, observed capabilities, access status, pending requests and Wallet aliases. Add `--json` for structured output.

## Configure a source and grant access

Save one JSON definition with `ptbk integration save --file crm.json`. Use `--file -` to read JSON from standard input. For example, a remote MCP source might have the following definition.

```json
{
    "name": "crm",
    "enabled": false,
    "kind": "http",
    "url": "https://crm.example.com/mcp",
    "credential": "crm-reader"
}
```

The definition enters the project's tools configuration and may be committed. Only use public fields. The `credential` field names the Wallet alias. Keep tokens out of URLs, Book text, configuration, commands, arguments and chat. The project can use its connected credentials across its enabled integrations with matching destinations. Use separate aliases for distinct service accounts.

```sh
ptbk integration list
ptbk integration credential crm --kind api-key --header X-API-Key
ptbk integration enable crm
ptbk integration test crm
```

Use a concealed interactive prompt or pipe a single value from a trusted secret manager. The default `credential` kind is `bearer`, sent in the Authorization header. An API key uses the specified header or defaults to `X-API-Key`. A successful save means the Wallet has received the credential. Test the connection to check whether the service accepts it.

Other source kinds are `sse` for a legacy MCP connection, `skill` for a URL or local path, and `stdio` for a local MCP program. A local program takes a `command`, optional public `args` and an optional `envKey` naming the environment variable that receives the raw credential. Treat the recipient process and all code it runs as trusted with this credential. Inspect the executable, arguments and environment binding before `ptbk integration approve <name>`. An approval covers the reviewed source on that host. Only approve trusted private destinations. A pending skill script has its own one-use `ptbk integration approve-script <request-id>`.

## OAuth

Run `ptbk integration oauth crm` for an HTTPS service with protected resource and authorization server metadata. Supply `--client-id <id>` for a pre-registered public client that permits an ephemeral loopback port. Otherwise the engine requests dynamic client registration. Open the authorization URL in your browser and check the issuer, account and permissions before granting access.

The engine uses the authorization code flow with S256 PKCE and a one-time state. A temporary listener on `127.0.0.1` accepts the result automatically on the same machine. On a remote host, the browser may display an unreachable loopback URL. Run `ptbk integration oauth-finish` on the engine host and paste the complete return URL at the concealed prompt. Treat this URL as sensitive. The flow expires after ten minutes or on engine restart.

The Wallet stores the tokens and registration under the selected alias and refreshes expiring access tokens when the provider supplied a refresh token. Unsupported providers, failed refreshes and invalid access require owner input. No browser login or model receives a token from Wallet.

## Review imports and pending requests

```sh
ptbk integration preview --source claude
ptbk integration preview --source cursor
ptbk integration preview --source codex
ptbk integration preview --file mcp.json
ptbk integration preview --source toml --file config.toml
```

The engine detects supported host configuration files without reading their contents until preview. A supplied file travels through the local channel and may contain private information. Preview returns disabled candidates with public fields only. Review each definition, save the ones you want and reconnect access through Wallet. Use `ptbk integration dismiss` to hide the import suggestion.

When a task needs missing or rejected access, its request appears in the list. Supply the credential for the matching integration or run `ptbk integration reject <request-id>` to decline. The same command declines requests to set up a source or run a skill script for that task. A locked Wallet with saved integration credentials requires unlocking before a managed source can be contacted, even when the source uses its name as an implicit credential alias. The task resumes with the outcome and must verify actual access before relying on it. Website sign-ins are independent.

## Rotate, remove and recover

Resubmit a credential to rotate it. An alias binds to the exact normalized HTTP(S) endpoint, including its path, or to a digest of a local command, arguments and environment key. An endpoint change requires a different alias or explicit removal of the previous binding.

```sh
ptbk integration disable crm
ptbk integration remove crm
ptbk integration forget-credential crm-reader
```

The first two commands manage the source. The last removes the local credential by **Wallet alias**, even after its source is gone. Revoke access separately with the provider when required.

The project Wallet encrypts integration secrets and their bindings in `.ptbk/wallet/credentials.json` using a separate encryption domain. Nonsecret pending workflow data in `.ptbk/wallet/integration-requests.json` includes the alias, destination, requesting agents and affected tasks. Keep the entire private Wallet and encryption directories in a protected backup. Existing 12-word recovery, rotation and confirmed reset apply to these credentials. Harness authentication and website logins retain their existing mechanisms.
