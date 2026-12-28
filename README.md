# Cloudflare SSR Functions

Server-side function runtime used by Suncoast shell applications. Function
implementations live in this repository and execute in a dedicated Cloudflare
Worker. Shell applications call the runtime through a private service binding;
they do not contain function-specific handlers.

Directus remains responsible for binding a token such as
`system.product_catalog` to a runtime handler and for rendering the returned
JSON through CMS-managed templates. Adding a handler or changing its behavior
deploys this Worker, not the shell.

## Supported migrated handlers

- `builtin.current_year`
- `builtin.current_iso_date`
- `builtin.current_iso_datetime`
- `builtin.site_key`
- `builtin.release_channel`
- `builtin.static_text`
- `outbound.cms_updates`
- `outbound.cms_products`
- `outbound.cms_changelog`
- `outbound.notification_enrollment`
- `outbound.public_status`

The token name is intentionally independent from the handler name. Any
published Directus `system.*` token can reference a registered handler.

The changelog handler paginates by distinct UTC release day rather than by
individual entry. Its `limit` defaults to 10 days, and every matching release
from a selected day stays together on the same page.

The public status handler can limit a display to selected component keys using
`outbound.query.include_components` or `outbound.query.exclude_components`.
Both are optional arrays of literal keys. The summary badge and counts use the
displayed components when a filter is configured. For example, Signal can use
`{"include_components":["signal"]}`, and WWW can use
`{"exclude_components":["signal"]}`. The GraphQL request uses the shell's
existing site and release channel in both cases.

## Commands

```bash
npm ci
npm test
npm run typecheck
npm run check
```

Deployments use the `preview` and `production` Wrangler environments. The
Worker is private (`workers_dev = false`) and is intended to be reached only by
Cloudflare service bindings.

The runtime needs the existing external-site Directus service identity through
the `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`, and `AUTH_AUDIENCE` secret bindings.
Do not add a second client or expose the Worker on a public route. The included
Terraform configuration resolves the existing values from the same Vault paths
used by the external shell; it does not copy them into GitHub secrets.

The repository intentionally does not install an automatic production apply
workflow. Connect the reviewed Terraform configuration to the existing HCP
Terraform preview and production workspaces only at the rollout checkpoint.

Roll out in this order:

1. Deploy both private runtime Worker services.
2. Deploy the generic shell service binding and client.
3. Reconcile the Directus registrations to `function_kind=runtime` and their
   fully qualified handler identifiers.

This order keeps existing pages on their current shell implementation until
the replacement runtime is reachable.

## License

Original work in this repository is licensed under the
[GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`).
Third-party materials and files with separate license notices retain their own terms.
