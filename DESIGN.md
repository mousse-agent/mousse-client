# Thread settings: model, reasoning and access

How the phone shows and changes the model, reasoning level and access of a thread on a computer.

## Concepts

- **Catalog**: what the computer offers (`composer.options`, `ComposerOptions`).
  - Accounts (`LlmProviderOption`): `instanceId` (required), the provider `id` for the logo, `label`, `models`, and `modes`, the access modes its models have, strictest first. An account is known by its `instanceId` alone; a row without one is dropped.
  - The computer lists models in a scope and checks a pick in the same scope: a thread's project (`threadId`), a new thread's project (`projectId`), or its own.
  - Models (`LlmModelOption`): `id`, `label`, `efforts`, `defaultEffort`, `thinkingOff`, `speed`.
  - `defaultModel`: the choice a thread without its own runs on.
  - `permission`: the access a new thread starts with when nobody picks one.
- **Model choice** (`ModelChoice`): `{ instanceId, model, effort? }`. This is exactly what the computer stores on a thread (`modelOverride`) and takes in `threads.setModel`.
  - `model` is an id the account lists. A context or speed variant (`@1m`, `:fast`) is a listed id of its own.
  - `effort` is one of the model's `efforts`, or `off` (offered unless the model says `thinkingOff: false`). Absent means the model's default.
  - The reasoning level is never part of the id. An id a provider lists with a level in it is just another listed id, sent as it is.
  - `choiceOf` in `computerSession.ts` reads a choice off the wire (`modelOverride`, `defaultModel`). One without an `instanceId` is no choice.
- **Access**: a `PermissionMode`. It is chosen when a thread is made and stays. Another mode means a fork of the thread (`thread.fork`).
  - A fork's mode is still a choice until its own first message (`firstSendPending`). Until then the Access row picks one, and that message carries it (`expect.permissionMode`).
- **Family**: display only. The picker groups an account's listed models by family label, with context chips and a Fast or Standard toggle that moves between listed variants. Grouping never makes up an id.

## Paths

Each behaviour takes one path.

1. **Read.** Opening a thread reads the catalog and the thread together (`load`).
   - The catalog is read in the thread's scope and kept per session and thread, so a thread opened again shows its models at once.
   - The thread comes from `threads.get` (`modelOverride`, `permissionMode`, and `projectId`, which `/new` uses).
   - Opening the Thread sheet reads both again, to pick up changes from another device.
   - Picks wait for the latest read (`ready`): until it is in, the Model and Fork sheets show but take no pick.
   - A read that can't reach the computer runs again when the link comes back.
2. **Show.** The model shows `pending ?? confirmed`, then the computer's `defaultModel`.
   - `describeChoice(providers, choice)` gives every surface (the title bar button, the Thread sheet, the model sheet and the new-thread rows) the account, the listed model, its name and context, whether Fast is on, the reasoning levels and the current level.
   - A stored level the model no longer takes shows as the model's default, which is what runs. A model the account no longer lists shows by its id, never as "Default".
3. **Change.** A pick makes a new `ModelChoice` from the one shown, with `pickVariant`, `pickEffort` or `pickSpeed`. Re-picking the choice's own family keeps its context and speed; another family starts on its standard speed. A level the new model doesn't offer is dropped. Every change goes through `selectModel`:
   - The model shows at once as pending.
   - Then the phone calls `threads.setModel { threadId, model: { instanceId, model, effort? } }` with a fresh idempotency key.
   - **Saved:** the value becomes confirmed and is stored.
   - **Refused**, as for a model without the thread's access mode: the pending value is dropped and the computer's words show. For that model, a button beside them forks the thread onto it (`thread.fork` with `model`) in the nearest stricter mode it has.
   - **Not confirmed** (`outcome_uncertain`, or the computer is out of reach): the pending value is dropped and the thread is read again. If the thread doesn't hold the pick, "The computer couldn't confirm this. Try again." shows.
   - A newer pick replaces an older one: each save is numbered, and only the newest one's answer counts.
   - A read that started before a save, or while one was on its way, never overwrites the model. Each read notes the save number and the saves in flight when it starts. An answer from an older read than the one shown is dropped.
   - A change of the model shown reads the context usage again, since the window size may have changed.
4. **New thread.** The new-thread screen holds a `ModelChoice` and an access mode before the thread exists. The catalog is read in the project's scope. The choice is the person's pick, else the project's remembered choice while the catalog still lists it (`listedChoice`, which drops a level the model no longer takes), else the default. The Access sheet offers the model's `modes`. A picked mode the model lacks stays shown with a line that says so, and Send opens the sheet instead of making a thread. A default it lacks gives way to the nearest stricter mode, with the same line. `threads.create` takes the model and mode shown, then the message goes.

## Where state lives

| State | Where | Notes |
|---|---|---|
| Catalog, default choice, default access | Computer | Held in memory per session |
| A thread's model choice and access | Computer (the thread record) | The truth |
| Pending picks, last read | `useThreadSettings` | Memory, per open thread |
| Last confirmed settings per thread | Phone storage (`composerPrefs`) | Shown at once on open, until the computer answers |
| Favorites | Phone storage, per computer | Keyed by account and family |
| A new thread's remembered choice | Phone storage, per computer and project | A `ModelChoice` |
| Context usage | `useContextUsage` | Its own hook, read only while shown, and again when the model changes |

## Delete

- `ModelSelection`, its `llmProvider`, the `modelSelection()` helper and `isModelSelection` in `composerPrefs`. `ModelChoice` and `isModelChoice` replace them. `LlmProviderOption.instanceId` and `LlmModelOption.efforts` are no longer optional.
- The `:<effort>` id suffix: `parseThinkingSuffixFromModelId`, `applyEffortToModelId`, `EFFORT_SUFFIXES`, `EFFORT_LEVELS`, `withEffortSuffix`, `getEffortsForModel`, `getCurrentEffort`, `getModelFastToggle`'s level handling, `uniqueEfforts`, effort on `ParsedModelVariant` and `ModelFamily`, `modelWithEffort`, and `selection()`/`modelAndEffort()` in `computerSession.ts`.
- The model helpers in `ComposerSheets`: `modelLabel`, `modelSummary`, `runSettingsOf`, `effortsOf`, `initialVariantOptions`. `describeChoice` and `pickVariant` replace them.
- Accounts without an instance: `listingKey`, `listingFor` and `listingModels` (`accountOf` replaces them), `isFavorite`, the row merging in `ModelSheet`, and `offersModel` with its provider fallback and suffix matching (`listedChoice` replaces it).
- Stars from before they were kept per account: `sharedFavoriteKey`, `favoriteToggles`.
- The read and write bookkeeping in `useThreadSettings` (`writes`, `saving`, `reread`, `shownOptions`, `shownDetails`, `startSave`, `endSave`, and the read again once saves settle). Per-setting save numbers and in-flight counts replace it (path 3). Its context-usage polling moves to `useContextUsage`.
- One catalog per session: `composerOptions` takes a scope, and the catalog is kept per thread.
- The composer's unused model pill: `ComposerModelControls`, `ComposerControls.model`, its model and context sheets, its footer and pill styles, and the two-row composer's `!controls` guard that left its send button to that footer.
- `ComputerSession.setThreadPermissionMode`, and what followed the computer's default access.
- Unused grouping: `ModelBrandSection`, `ModelFamilyGroup`, `groupProviderModels`, `groupFamiliesByBrand`, `BRAND_SECTION_ORDER`, `brandSectionSortKey`, `findModelFamily` (`familyOf` replaces it), `getModelDisplayLabel`, `getFamilyDisplayLabel`, `ModelFamily.hasSubOptions`.
