# Knowledge discovery and intent continuity opportunities for PACT

Research date: September 15, 2026. These are recommendations, not approved product requirements or implementation acceptance evidence.

Implementation follow-up: the owner subsequently authorized the five recommendations. See [the workflow guide](../CONTEXT-DISCOVERY.md) and [verification](../VERIFICATION.md) for implemented behavior. This report retains the original research findings.

## Recommendation

Build a verified task briefing first, improve retrieval alongside it, and use the same underlying relationships for a focused browser explorer and impact review. Understand-Anything supplies useful discovery and presentation patterns. Intent-continuity supplies a useful separation between finding related history and deciding whether it applies. PACT already supplies the approval, revision and permission machinery that both approaches would need in a shared project workspace.

The intended user experience is concrete: open a task and see its pinned requirements, the evidence behind them, relevant unresolved decisions, and any newer revisions that need explicit adoption. An agent should receive the same briefing through MCP, with citations and an explanation of omissions.

Do not introduce a graph database or an autonomous requirement publisher for this work. Start with PACT's existing PostgreSQL data and shared operation services. Keep private deployments independent and maintain the existing POC checkout/check-in contract.

## Research scope and evidence

Source snapshots inspected:

| Project | Snapshot | Evidence gathered |
|---|---|---|
| Understand-Anything | `6df3065f1d8ddc2ce3615314d1d493f36d6b1c80`, September 12 | README, graph schemas, parser and merger, analyzer instructions, search engines and dashboard wiring, graph layouts, incremental processing, viewer, package manifests, CI, releases and relevant open issues |
| intent-continuity | `6eb2112ecc4d61a2ce63c08d4362833c1766c174`, September 14 | All principal Python modules, synthetic experiment, license, controlled verification comparison and additional resolver probes |
| PACT | Local head `c4b8f2a2d3c283786d660e0e1df670e7be759020` plus existing working changes | Current execution entries, platform/product/task plans, SQL context services, task pins, legacy graph/MCP services, workspace search, architecture and permissions |

PACT's remote default branch was verified as `main`, then at `7f9033698f5304a557c62cc187f94d8d2707b04f`. This assessment describes the inspected local source, not a fresh deployed-instance audit. Pre-existing working changes were preserved. No live knowledge endpoint, customer corpus or private deployment was accessed.

The public repositories were cloned outside PACT. Upstream skills were read as research material; their installation and agent orchestration instructions were not invoked. No plugin or application dependency was installed.

Verification performed:

- Understand-Anything's wiki-parser test module ran nine tests on Windows: eight passed and one case-sensitive-filesystem test skipped. This is narrow parser evidence, not a complete upstream application test.
- The GitHub API reported successful upstream CI for the inspected Understand-Anything head. [Pinned-head run](https://github.com/Egonex-AI/Understand-Anything/actions/runs/34675814111).
- intent-continuity's complete synthetic experiment reproduced its published results. Additional checks are detailed below. Python 3.14 ran the code through a package loader because the temporary checkout directory has a different name from its Python import package.
- No full LLM analysis, embedding generation, upstream dashboard usability session or PACT application validation was performed. The article linked by intent-continuity could not be fetched; conclusions rely on its repository and executable code.

## What Understand-Anything actually offers

### Useful architecture and interaction patterns

Understand-Anything separates deterministic structural extraction from model-written explanations. Its code workflow combines Tree-sitter analysis with summaries, architectural groupings and tours. Its wiki workflow parses Markdown links and categories, then asks an article analyzer for entities, claims and implicit relationships. This separation is worth adopting: a stored source reference and an AI interpretation should have different origins and different authority. [Code workflow](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/README.md), [wiki workflow](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/skills/understand-knowledge/SKILL.md).

Its graph format includes typed nodes and relationships, architectural layers, tours and an analyzed commit. The dashboard provides distinct code, knowledge and domain views, plus overview/learning/detail modes. Knowledge layout runs in a worker, and focus mode can restrict navigation to a node's immediate neighbors. These are useful patterns for avoiding a screen filled with every relationship in the project. [Schema](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/packages/core/src/schema.ts), [dashboard state](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/packages/dashboard/src/store.ts), [knowledge view](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/packages/dashboard/src/components/KnowledgeGraphView.tsx).

Its diff skill finds changed files, checks graph freshness, follows one-hop connections and produces a dashboard overlay. This is an advisory dependency review, not proof that every affected behavior was found. PACT could adapt that interaction for requirement changes and task pins. [Diff workflow](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/skills/understand-diff/SKILL.md).

### Important limits for adoption

| Finding from source | Consequence for PACT |
|---|---|
| A cosine-similarity search implementation exists, but dashboard `setSearchQuery` routes both search modes through the same fuzzy engine | A copied semantic-search switch would not provide semantic retrieval. Implement and measure an actual retrieval path |
| Wiki detection expects an `index.md` and Markdown wiki conventions; raw files become lightweight metadata nodes | It cannot directly read PACT's reviewed PostgreSQL records or replace full evidence capture |
| The wiki parser places only the first 3,000 characters of article text in the analyzer input | Do not use its output as evidence of complete long-document analysis. PACT needs full-source retention, bounded chunks and coverage reporting |
| The schema aliases `decision` to `claim` and `task` to `step` | Do not use this schema as PACT's canonical domain model. These are distinct records in PACT |
| Graph repair can default a missing edge type to `depends_on`; entity merging uses normalized names | A PACT importer must report malformed relationships and use stable IDs. It must not invent dependency meaning or merge different people with the same name |
| Relationship weights include prescribed values such as 0.9 for a contradiction | A weight is not a calibrated probability or a human approval |
| The viewer uses a local token and loopback server | Hosted PACT needs its own live session/grant checks on every data and artifact request |

Sources: [search engine](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/packages/core/src/embedding-search.ts), [dashboard wiring](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/packages/dashboard/src/store.ts), [wiki parser](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/skills/understand-knowledge/parse-knowledge-base.py), [merger](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/skills/understand-knowledge/merge-knowledge-graph.py), [article analyzer](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/agents/article-analyzer.md), [viewer](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/packages/viewer/bin/viewer.mjs).

The source includes content hashes, structural fingerprints, changed/deleted-file processing and freshness checks. Those ideas are valuable for derived indexes. However, a structural fingerprint does not establish that prose or business meaning stayed unchanged. PACT should invalidate a summary when its source content changes, even if code signatures remain identical. [Fingerprint implementation](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/packages/core/src/fingerprint.ts).

The inspected benchmark sample covers 459 files and 127,155 lines in approximately 11.7 seconds. It explicitly excludes LLM inference and dashboard generation, reports degraded status, and lists 20 skipped files. It provides no complete analysis cost or hosted PACT capacity result. An open issue requests an end-to-end token/cost measurement. [Benchmark sample](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/docs/benchmarks/samples/understand-anything-pr587-full-sample.md), [cost measurement issue](https://github.com/Egonex-AI/Understand-Anything/issues/657).

Open reports about reversed relationship aliases, missing TypeScript path aliases and incremental graph completeness are useful regression inputs. Issue reports are not independent proof that each bug remains reproducible at the inspected commit. The alias-direction report does correspond to a mapping visible in the inspected schema. [Direction issue](https://github.com/Egonex-AI/Understand-Anything/issues/653), [path-alias issue](https://github.com/Egonex-AI/Understand-Anything/issues/629), [incremental issue](https://github.com/Egonex-AI/Understand-Anything/issues/641).

## What intent-continuity adds

The useful pattern is an explicit pipeline: retrieve candidate requirements, verify applicability, then compile the surviving context with provenance. Its domain relationships also bring in adjacent concerns. For example, authentication work retrieves security and API requirements even when the task wording does not repeat them. [Retrieval](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/retrieval.py), [domain schema](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/domain_schema.py).

This is a small standard-library Python demonstration with hand-authored extraction rules and a deterministic implementation template. It has no persistent store, human approval policy or hosted authorization model. Its condition named `semantic_naive` uses word overlap, not embeddings. [Extractor](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/extractor.py), [agent](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/agent.py), [data model](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/data_model.py).

### Reproduced results and what they establish

I ran the experiment against its 70 synthetic interactions and eight tasks:

| Condition | Tasks passed | Requirement violations | Reported context size |
|---|---:|---:|---:|
| No historical context | 0/8 | 14 | 0 |
| Naive lexical retrieval | 4/8 | 7 | 155 |
| Intent-aware retrieval plus verification | 8/8 | 0 | 199 |

The context-size column is a whitespace word count in `compiler.py`, although the experiment calls it tokens. These figures are not tokenizer measurements, API cost or a demonstrated reduction in context use. The complete comparison also changes candidate generation, so its improvement cannot be attributed solely to verification. [Experiment](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/run_experiment.py), [compiler](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/compiler.py).

I added a controlled comparison using identical intent-aware candidates and identical compiler/checker code. Without verification, seven of eight tasks passed with one violation. With verification, eight passed with no violations. This isolates a benefit within this fixture. It does not measure real coding agents or establish a general success rate.

The checker derives expected fields from the extracted record index and a hand-authored task checklist. Its scope is intentionally narrow. A PACT evaluation should use independently reviewed expected answers and held-out examples, including plausible but incorrect extra requirements. [Checker](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/checkers.py), [metrics](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/metrics.py).

### Resolver behavior PACT must change

The verifier builds supersession information only from retrieved candidates, filters scope, and then keeps the most recent value per effect key. Additional synthetic probes produced these results:

| Probe | Observed upstream behavior | Required PACT behavior |
|---|---|---|
| A replacement and its original are both retrieved | Replacement survives | Accept replacement only when PACT's authoritative lifecycle says it applies |
| Search retrieves the original but misses its replacement | Original survives | Check revision/supersession state independently of search ranking |
| An out-of-scope replacement points to an applicable original | Both disappear | Evaluate valid replacement relationships and scope together; an inapplicable proposal must not erase applicable context |
| Two different values have no explicit supersession link | Most recent wins | Preserve the unresolved conflict and route it through PACT's review policy |

The out-of-scope probe directly supplies records to the public verifier. Its normal extractor would not generate that cross-scope replacement in the bundled fixture. It tests a boundary that matters if an external source or future adapter supplies records. [Verifier](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/verification.py).

The extractor also infers supersession when a later statement changes the value for a component, scope and effect key. PACT must treat that as a proposed interpretation. Newer source text cannot replace approved requirements by chronology alone.

## What PACT already has

| Area | Actual local implementation | Opportunity |
|---|---|---|
| Evidence and approval | Immutable source revisions, content hashes, classification, proposals, named votes and application receipts | Use these to verify retrieved material rather than invent a second authority model |
| Task context | Explicit approved revision pins and separate evidence links; task reads report newer revisions and open conflicts | Assemble a complete briefing and explain changes that need adoption |
| Legacy relationships | Payload `relations`, typed edges, `wiki.analyze_impact` and `analyzeImpactBfs` | Bridge to the newer reviewed records and task IDs; do not rebuild a second disconnected graph |
| Search | New context queries use `ILIKE`; records sort by title, sources by creation date; the quick dialog requests eight of each | Add relevance ranking, snippets, result continuation and lifecycle filtering |
| Legacy retrieval | `wiki.search` scans eligible collections in pages; `wiki.ask` returns a search-hit summary with citations | Unify discovery without silently conflating legacy publications and reviewed records |
| Graph appearance | `KnowledgeGraph.tsx` explicitly renders a decorative network with no project data | A data-backed relationship explorer would be a new browser capability |
| Shared operations | Browser and MCP dispatch to the same services; task-context access checks separate grants | Add new reads here and preserve checks for each linked object |

Local evidence: [context service](../../src/modules/context/service.ts), [task service](../../src/modules/tasks/service.ts), [visibility](../../src/modules/visibility.ts), [legacy graph](../../src/lib/wiki-graph.ts), [legacy MCP backend](../../src/mcp/payload-backend.ts), [workspace search](../../src/components/WorkspaceSearch.tsx), [decorative graph](../../src/components/KnowledgeGraph.tsx), [operations](../../src/modules/operations.ts).

In particular, `context.read` is not currently a verified task-context compiler. Its record query returns the selected/current revision and its classification, including legacy content, and can return a record shell without an applied revision. Its source query can return multiple revisions. An agent-facing briefing must make eligibility and history semantics explicit instead of treating every matching row as current approved intent.

## Ranked opportunities

### 1. Verified task briefings

Highest priority. Add a read-only operation, provisionally `context.briefing`, accepting a task and optional bounded work scope. Names in this report are proposals, not existing API commands.

Return separately:

- The task's exact approved context pins and their citations.
- Current related approved constraints discovered through explicit links and configured component relationships.
- Newer available revisions that the task has not adopted.
- Supporting evidence, explicitly labeled as evidence.
- Open conflicts and proposals, with their owner and next action where readable.
- Missing sources, stale derived information and truncated retrieval, with reasons.

An old task pin remains the task's chosen revision until explicitly changed. A briefing can show the newer decision without silently replacing the pin. Distinguish the question "what governs this task?" from "what is currently approved for the project?"

Start with existing pins and evidence references. Add optional scope/component metadata through shared configuration and reviewed associations. Keep a default empty installation useful without repository connections. A model can later summarize a briefing, but the operation should be useful without a model.

### 2. Ranked, lifecycle-aware search

Use PostgreSQL full-text ranking for document bodies and title weighting. Evaluate trigram matching for misspelled names and short queries. PostgreSQL supports both; validate extension availability on the actual hosting configuration before selecting the migration. Preserve exact identifier lookup. [Full-text documentation](https://www.postgresql.org/docs/current/textsearch-intro.html), [trigram documentation](https://www.postgresql.org/docs/current/pgtrgm.html).

Return small excerpts and stable revision citations rather than full source bodies in a search dialog. Add a full result page or continuation control, explicit `hasMore`, and filters for approved context, legacy content, evidence and history. Expand to tasks only through their existing board and key grants.

Evaluate embeddings only after measuring the lexical baseline. If added, record embedding model/version and source revision, protect the index as private project data, and recheck eligibility when assembling results. Similarity scores should never determine approval or override a task pin.

### 3. Focused relationship explorer and impact preview

Add a related-items panel first. For a record or task, show source citations, linked tasks, pending actions, conflicts and relevant history. Then provide an optional graph of the same readable relationships, initially one hop with explicit expansion and result limits.

PACT's legacy breadth-first impact helper traverses `impacts` edges in both directions and can collect duplicates. Review direction semantics and deduplication when adapting it. Preserve legacy collection/slug identity while adding a verified mapping to reviewed record UUIDs and exact revisions. Do not assume a legacy slug identifies the newer record.

Before a requirement is applied, show tasks that pin the affected revision and explain why each appears. A later code adapter can add affected files and tests, but structural dependency is only possible impact. Keep task updates explicit and separate from context application.

A React Flow client component is a plausible option because Understand-Anything already uses it with React 19. PACT would still need its own Next.js integration, accessible list equivalent, keyboard behavior, lazy loading and server-authorized data. Avoid importing the upstream dashboard's entire Vite application. [Dashboard dependencies](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/understand-anything-plugin/packages/dashboard/package.json), [React Flow performance guidance](https://reactflow.dev/learn/advanced-use/performance).

### 4. Revision-aware summaries and guided onboarding

Create a short walkthrough of a feature's purpose, current decisions, open questions and active work. Let people choose overview or technical detail without changing their permissions. Cite exact record revisions and identify AI-generated explanations.

Cache explanations against source hashes and generator versions. An edited source marks its derived summary stale; unchanged signatures do not excuse stale meaning. Keep existing history and approval receipts intact when a cache is rebuilt.

### 5. Optional code knowledge adapter

Use a pinned Understand-Anything analysis on an authorized repository to explore implementation structure and assist developer onboarding. Store any resulting private graph as a derived artifact with repository identity, commit, tool version, covered paths and failures. Connect it to PACT through an explicit adapter.

Do not commit private project graphs into the reusable PACT repository. The upstream sharing advice to commit graph JSON fits some code repositories but conflicts with PACT's separation of instance data. Keep analysis workers isolated from application credentials and do not run analyzed project code or model-suggested commands.

This remains optional. PACT should continue to work when no source repository or agent client is connected. Automated design reconciliation and per-file MCP editing remain deferred.

## Proposed implementation shape

```mermaid
flowchart TD
    A[Task pins and permitted project search] --> B[Candidate records and explicit relationships]
    B --> C[Check permissions, revisions, scope and decision state]
    C --> D[Briefing with citations, conflicts and gaps]
    D --> E[Browser task briefing]
    D --> F[Scoped MCP briefing]
    B --> G[Bounded relationship and impact view]
    H[Optional code analysis at a pinned commit] --> B
```

Keep the authoritative stores unchanged initially. Query their existing relationships. If measured latency later justifies an index, make it rebuildable and versioned independently of approval records.

A derived relationship should identify both endpoint types/IDs/revisions, relation type and direction, its provenance, and whether it was explicitly recorded, structurally extracted or inferred. Keep lifecycle classification separate from relationship origin. An observed citation does not mean its claim was approved.

A briefing should record its task version, record/source revision manifest, query/scope, generation time, compiler version and coverage limits. Cached briefings must recheck current grants. An operational read result must not resemble an approval receipt.

Do not determine validity only inside a ranked top-N result set. Fetch authoritative state for every candidate and its replacement chain, then apply task-pin and scope policy. Preserve an unresolved conflict instead of choosing the latest timestamp. Any later write continues to use PACT's normal version and approval checks.

## A bounded first delivery and evaluation

Implement one task briefing panel and its shared read operation using existing pins, source revisions and conflict metadata. No AI extraction is required for this first slice. Follow it with ranked search and a related-items panel. Estimate implementation effort after checking the latest integration head and reviewing this scope; no delivery date is established by this research.

Use a synthetic fixture with independently written expected answers, then a separately authorized pilot corpus. Proposed acceptance checks:

1. A newer unapproved source cannot displace an approved requirement.
2. A superseded search hit is detected even when its replacement was outside the ranked results.
3. An older task pin is retained and a newer approved revision is clearly offered for explicit adoption.
4. Conflicting approved statements remain visible as unresolved; no timestamp tie-break publishes an answer.
5. Prototype-only guidance does not govern production work; unknown scope is explicit rather than guessed.
6. Task-only grants cannot reveal document titles, excerpts, IDs, edges or private neighbor counts through the new reads.
7. Revoked keys lose access on the next request, including cached briefings and graph artifacts.
8. A relevant passage beyond character 3,000 and a relevant item beyond initial search limits remain discoverable.
9. Renames, missing sources, stale indexes and unavailable optional integrations produce explicit gaps.
10. Browser and MCP return the same eligible revision IDs for the same actor and query.

Measure required-context recall in the first five and first ten results, incorrect authoritative claims, missed conflicts, stale guidance, time to understand a task, latency and returned context size. Use a real tokenizer if reporting model tokens. Compare the same candidate set with and without verification to isolate its contribution, then separately measure improved retrieval. Proposed hard gates are zero unauthorized disclosures and zero automatic promotion of unapproved/conflicting material in the fixture. Quality and latency targets should follow a measured baseline.

These features do not close PACT's separate pilot, SMTP, hosted capacity, independent deployment or upgrade acceptance gaps.

## Reuse decision

| Choice | Recommendation |
|---|---|
| Copy both products wholesale | Do not adopt. Neither supplies PACT's reviewed lifecycle or shared authorization model |
| Install Understand-Anything as an optional developer analysis tool | Worth a separately scoped trial on a pinned, non-sensitive repository snapshot |
| Embed the existing upstream viewer into hosted PACT | Avoid for the first release; its local access model is different |
| Adapt graph navigation, freshness metadata and deterministic extraction patterns | Recommended selectively |
| Port intent-continuity's retrieve/verify/compile separation into TypeScript | Recommended, using PACT's own authority and conflict semantics |
| Copy intent-continuity's dictionaries, latest-value resolver or synthetic success claims | Do not adopt as platform policy or evidence |
| Add Neo4j, an embedding service or always-running analysis agents immediately | Defer until a measured workload demonstrates a need |

Both upstream repositories include MIT licenses. Preserve their notices if copying code or substantial portions, and inspect the dependency licenses of anything actually adopted. [Understand-Anything license](https://github.com/Egonex-AI/Understand-Anything/blob/6df3065f1d8ddc2ce3615314d1d493f36d6b1c80/LICENSE), [intent-continuity license](https://github.com/Emmimal/intent-continuity/blob/6eb2112ecc4d61a2ce63c08d4362833c1766c174/LICENSE).

The next concrete action is to turn the first briefing slice and its acceptance cases into a reviewed implementation proposal against the latest `main`. This research does not create tasks in an external tracker, approve requirements, authorize a merge or deploy a change.
