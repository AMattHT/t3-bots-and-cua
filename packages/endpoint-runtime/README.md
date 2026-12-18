# Interactive endpoint agent

Start the agent from a terminal on the signed-in desktop you want to control. Windows OpenSSH typically runs commands in Session 0, where desktop capture and input are unavailable. On macOS, grant the terminal Screen Recording and Accessibility permissions. The Linux backend needs an X11 desktop.

**Anyone with the bearer token can run commands and control the desktop as the signed-in user.** Use a dedicated high-entropy token, restrict network access to the T3 server, and keep the agent in the foreground. T3 Code applies bot policies and approvals before sending requests. Direct authenticated requests have the user's full local privileges.

1. In a checkout with workspace dependencies installed, supply the token through the `T3BOT_AGENT_TOKEN` environment variable.
2. From the repository root, run `node packages/endpoint-runtime/src/agentServer.ts`. It listens on `127.0.0.1:4789` by default. Stop it with Ctrl+C.
3. For a LAN or Tailscale connection, set `T3BOT_AGENT_HOST` to the interface IP and optionally set `T3BOT_AGENT_PORT`. Non-loopback binds require `T3BOT_AGENT_TLS_CERT` and `T3BOT_AGENT_TLS_KEY` pointing to PEM files. Use a certificate trusted by the T3 server that covers the hostname in the endpoint URL.
4. On the T3 server, store the matching secret in a separate environment variable such as `WIN11_AGENT_TOKEN`. Set `T3BOT_TRUSTED_AGENTS` to a JSON map such as `{"https://win11.example.net:4789":"WIN11_AGENT_TOKEN"}`, then restart the T3 server. Set the endpoint transport to `remote-agent` and use that same URL and variable name for `baseUrl` and `authTokenEnvVar`. Plain HTTP is supported only on `127.0.0.1`.
