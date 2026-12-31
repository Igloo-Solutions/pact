# The architecture map

The map answers three questions for people and agents: what the project is built from, where each part runs, and how the
parts connect. People read it on the Architecture page. Agents read all of it with `context.architecture`.

PACT shows what the team recorded. It does not look at running systems, so it never says that something is deployed or
healthy.

## Where it lives

The map is one fenced `pact-architecture` block of JSON inside an ordinary wiki document. The text around it can explain
whatever a list cannot. Because it is a document, it is reviewed, versioned and changed by decisions like any other. An
administrator, or an agent acting for one, chooses which document holds it, on the Architecture page or with
`instance.set_architecture`. Only the applied wording is read, never a draft.

## Write the first one

The Architecture page has a prompt to copy into an agent. The agent looks at the code and hosting it can reach and
proposes the document; a person decides it; an administrator chooses it. Anything nobody could confirm belongs under
`unknowns`, not in a guess.

The block holds:

| Field | What it says |
|---|---|
| `schemaVersion` | 1 |
| `verifiedOn`, `maintainer` | The day somebody last checked it, and who keeps it |
| `summary` | One or two sentences on the system |
| `environments` | `id`, `name`, `purpose`. The first is the one the page opens on |
| `components` | `id`, `name`, `kind`, `purpose`, and `repositories` as `{repository: "owner/name", paths}` |
| `placements` | Which `component` runs in which `environment`: `provider`, `resource`, `region`, `hostnames`, `note` |
| `connections` | `from` and `to` components, and the `purpose` |
| `documents` | Other documents it relies on: `recordId`, `revision`, `about` |
| `unknowns` | What nobody has confirmed |

A map is at most 64 KiB. Unknown fields and references to parts that are not listed are refused. So are obvious
credentials: known key formats, a password inside a connection string, and a generated-looking run of letters and digits
after `bearer`, `password=` or `token:`. The refusal names the place and leaves the value out. Variable names,
placeholders such as `${DB_PASSWORD}` or `<password>`, paths named in words, links to a vault or console, AWS resource
names and wording about how a secret is handled pass. This check cannot catch everything: never write a secret, name
where it is kept.

## What PACT checks

- A map last checked 90 or more days ago, or dated more than a day ahead.
- A document that was never reviewed, is archived, or has an open conflict.
- Cited documents that have changed, been archived or are missing.
- Parts with no recorded home.
- With GitHub connected, repositories the map leaves out and repositories it names that are not connected.

These appear above the map and in `gaps`. Checking or proposing wording that would leave the map unreadable says so before
anyone decides it. If a later version of the document breaks the block, the page and the tool say
what to correct instead of showing an older map.

## Access

Reading needs access to documentation; a key needs `wiki:read`. Repository evidence also needs `tasks:read`. Choosing the
document needs an administrator, or a key with `wiki:write` whose sponsor is one.
