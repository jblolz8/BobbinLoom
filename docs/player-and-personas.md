---
title: Player character & personas
section: World
order: 60
---

# Player character & personas

You are a character in the story. The model narrates the world and everyone in it, but never
your decisions — and the app keeps your character's own state the same way it keeps the cast's.

## The player character

The player character is a field on the playthrough itself, not a member of the cast:

```
{ name, description, bodyType, appearance, clothing[], conditions[], flags[] }
```

Being flat is deliberate. The cast carries things the player never needs — a template, a
current location, a memory summary — and the player carries nothing the cast doesn't: no
stats, no skill checks, no separate sex/gender plumbing. What describes your character is what
you or the scenario wrote.

**The Player tab** in the play view shows that state as the world currently sees it:

| Section | Shows |
|---|---|
| Body | Body type and the description you play with |
| Appearance | The appearance text |
| Clothing | Structured items, one per slot, each with an optional state note |
| Conditions | The temporary status conditions currently on you |
| Player Flags | Lasting tags, knowledge, and narrative markers |
| Inventory | What you're carrying, with quantities |

While your conditions, clothing, and inventory naturally evolve as the story moves through model
patches, the Player tab also provides direct interactive control mid-story:

- **Edit Profile**: Click **Edit Profile** to update your `name`, `description`, `bodyType`, `appearance`, and structured `clothing` slots mid-story (`PUT /api/playthroughs/:id/player`) without modifying the source persona in your library.
- **Conditions & Flags**: Add new conditions or flags via the **+ Add** buttons, click any condition or flag to edit it in place, or tap the **×** button to remove it immediately.
- **Inventory Controls**: Use **+ Add Item** to add new items, inline **`-`** / **`+`** buttons to adjust stackable quantities, **Edit** to update an item's name, type, description, stackability, or quantity, and **Remove** to drop it (`POST /api/playthroughs/:id/inventory-action`). Mid-story player and inventory edits never rewrite historical turn snapshots.

## Personas

A persona is a reusable player template: the same person, ready to drop into any new story.

```
data/personas/<slug>/     one folder per persona
```

A persona holds a name, description, body, appearance, and initial clothing — authored as
guided `- Key: Value` and `- Slot: Garment` bullets that parse into structured clothing slots.
The shipped default persona is **John Bobbin** (`data/personas/player/player.json`). Choosing a
different default persona saves `defaultPersonaId` in `data/user-settings.json` (gitignored) so
the committed default persona file remains untouched.

The default persona is pre-selected when you start a new playthrough, and the setup step lets
you pick a different one for that story.

## Copy-on-create

Starting a playthrough **copies** the persona into the playthrough's player character. From
that point the two are independent:

- editing a persona changes that persona, and every playthrough you start with it afterwards
- it does not reach into a story already in progress

That is why the player character's clothing list is its own: what you're wearing three chapters
in is story state, and the persona's starting clothing is only where it began.

## Macros

A persona's description, body type and appearance may use `{{user}}`, which resolves to the player
name the playthrough was created with. Because a persona is copied into a playthrough at creation,
editing the persona later does not rename the player mid-story. `{{char}}` has no meaning in player
text and is left as written — name a specific character instead.
