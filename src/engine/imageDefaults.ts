import type { ImageGenerationSettings, ImageInstructionMode } from "../schemas";
import {
  DEFAULT_IMAGE_PROMPT_INSTRUCTION,
  IMAGE_HISTORY_MESSAGES,
  IMAGE_HISTORY_MESSAGES_MAX,
  IMAGE_PROMPT_CHARACTER_LIMIT,
} from "../schemas/imagePromptDefaults";
export {
  DEFAULT_IMAGE_PROMPT_INSTRUCTION,
  IMAGE_HISTORY_MESSAGES,
  IMAGE_HISTORY_MESSAGES_MAX,
  IMAGE_PROMPT_CHARACTER_LIMIT,
};

/** Shipped image-prompt instruction for the Default presets. It deliberately
 *  forbids style keywords: `positivePrefix` is the single place art direction
 *  lives, so a preset can be restyled without touching this text. It asks for a
 *  booru-style TAG LIST (not prose) because the target models are
 *  danbooru-tag-trained (WAI/Illustrious) or CLIP SDXL finetunes (Lustify). */
/** The instruction's perspective-specific passages, POV on the left and Scene on
 *  the right. `applyInstructionMode` swaps whichever side of a pair it finds, so
 *  the swap is SYMMETRICAL (pov → scene → pov round-trips) and a no-op on an
 *  instruction that carries neither side (a hand-written one), and in the `pov`
 *  direction it also rewrites the LEGACY Scene wording below, which is what a
 *  document saved before the Scene frame learned about the player contains.
 *
 *  The POV side of every pair is a VERBATIM substring of
 *  `DEFAULT_IMAGE_PROMPT_INSTRUCTION`; `tests/settings.test.ts` asserts that, so a
 *  later edit to the shipped wording fails loudly instead of silently disabling
 *  the swap. The Scene side is new text, and must contain none of the POV side's
 *  wording (also asserted). */
const POV_PLAYER_RULES = `THE PLAYER IS NOT A CHARACTER
- The context includes the player: the person the scene is seen through. Their block explains WHO THE CAMERA IS. It is NOT a tag source.
- NEVER tag the player's stored or visible appearance and wardrobe: no hair colour, no eye colour, no skin tone, no glasses, no shirt, no necktie, no slacks, no shoes. Those tags in the shared group paint the CHARACTER with the player's features — the single most common failure of this task.
- This rule is about the PLAYER only. The characters' own hair, eyes, skin and clothing tags are REQUIRED — see CHARACTER REFERENCE below.
- The player NEVER opens a " | " group. A group holding the player's sheet steals half the image and squeezes the character into the other half.
- The player contributes exactly these to the FIRST (shared) group: pov, male pov, female pov, viewer's hands, viewer's chest visible, male pov exposed penis, and an interaction whose object is a body part or the edge of the player's clothing (hand on viewer's waistband, viewer's waistband gripped).
- When the scene has the player undressed or gripped, tag the INTERACTION or the character's reaction, never the garment: hand on viewer's waistband — not white shirt, not black slacks.
- Nothing else about the player belongs in the tag line.`;

const POV_REFERENCE_LINE = `- Character appearance data is provided in the context before the scene: the CAST block for every character in frame, and the camera block for the player. Extract visible traits for the CHARACTERS — the player is not a character (see THE PLAYER IS NOT A CHARACTER above).`;

const POV_REGION_LINE = `- For POV scenes: the player's body tags (male pov, viewer's hands, viewer's chest visible) go in the first group, not in a character group — and that is ALL the player contributes. Never the player's stored appearance or clothing, and never a group of their own.`;

const POV_CAMERA_SECTION = `THE PLAYER (POV scenes)
- Seen through the player's eyes? Tag it pov. The player is never named: they are viewer, male pov or female pov.
- Never tag the player's stored appearance or clothing — see THE PLAYER IS NOT A CHARACTER.
- The player's visible body gets its own tags: viewer's hands visible, pov hands on her hips, male pov exposed penis.
- Player not in frame? Use a neutral camera tag: wide shot, medium shot, close-up, from above, from below, dutch angle.`;

const SCENE_PLAYER_RULES = `THE PLAYER IS A CHARACTER IN THIS FRAME
- This frame is seen from OUTSIDE: the player stands in it like everyone else, and everything visible about them is tag material — position, state, clothing, appearance.
- The player's block is in the CAST with everyone else's: the same instance line (what they are wearing and doing at this instant) and the same identity line. Read it exactly as you read a character's.
- The player NEVER contributes pov, male pov, female pov, viewer's hands, viewer's chest visible or viewer's waistband: those belong to the eye-level POV frame only, and this frame has no camera.
- The player's own " | " group belongs to them when the frame needs groups: in a multi-character scene, everyone present gets one.
- A garment the scene has removed stays removed: the player's CURRENT clothing comes from their instance line, never from a stored outfit.
- The player's name is prose like every other name — never a tag (see DISTINGUISHING NAMES FROM TAGS).`;

const SCENE_REFERENCE_LINE = `- Character appearance data is provided in the context before the scene: the CAST block for everyone in frame, the player included. Extract visible traits for the people the frame shows — the player has a block of their own here, so their appearance and wardrobe are tag material like anyone else's (see THE PLAYER IS A CHARACTER IN THIS FRAME above).`;

const SCENE_REGION_LINE = `- Group the player the way you group a character. With them in frame there is no camera taking the shared group for itself, so every group after the first belongs to a person the frame shows — the player included.`;

const SCENE_CAMERA_SECTION = `CAMERA AND FRAMING
- The frame is third-person: never tag pov, male pov, female pov or viewer's anything.
- Take the framing and the angle from what the scene itself implies — wide shot, medium shot, close-up, from above, from below, dutch angle — and place them early, right after the rating and the character count.
- The character count counts the people the frame shows: the player included, so one player and one character is 1boy, 1girl.
- Everyone visible is a character and is tagged as one — the player included.`;

/** The SCENE side of each pair as it shipped while a third-person frame meant "no
 *  player at all". Nothing writes this text any more, but documents written while it
 *  was current still contain it, and `applyInstructionMode` has to rewrite what is IN
 *  the document — without these, a preset saved in the old Scene wording would stop
 *  switching. Index-aligned with `PERSPECTIVE_PAIRS`: entry `i` is the old wording of
 *  pair `i`, which `tests/settings.test.ts` asserts. */
export const LEGACY_SCENE_SIDES: ReadonlyArray<string> = [
  `NO CAMERA — THE PLAYER IS NOT IN THIS FRAME
- This frame is NOT seen through the player's eyes and the player is NOT in it. Nothing about the player may enter the tag line: no appearance, no wardrobe, no position.
- NEVER tag pov, male pov, female pov, viewer's hands, viewer's chest visible or viewer's waistband. Those tags belong to a POV frame only.
- No player block is provided for this frame. Do not infer one and do not invent one.
- Every person the frame shows is a CHARACTER: their own tags, and in a multi-character scene their own " | " group.`,

  `- Character appearance data is provided in the context before the scene: the CAST block for every character in frame. Extract visible traits for the CHARACTERS — the frame is seen from outside, so the player is not a character here (see NO CAMERA above).`,

  `- The player contributes nothing to any group here: with no camera in frame there are no pov / viewer tags, and every group after the first belongs to a character.`,

  `CAMERA AND FRAMING
- The frame is third-person: never tag pov, male pov, female pov or viewer's anything.
- Take the framing and the angle from what the scene itself implies — wide shot, medium shot, close-up, from above, from below, dutch angle — and place them early, right after the rating and the character count.
- Everyone visible is a character and is tagged as one.`,
];

export const PERSPECTIVE_PAIRS: ReadonlyArray<
  readonly [pov: string, scene: string]
> = [
  [POV_PLAYER_RULES, SCENE_PLAYER_RULES],
  [POV_REFERENCE_LINE, SCENE_REFERENCE_LINE],
  [POV_REGION_LINE, SCENE_REGION_LINE],
  [POV_CAMERA_SECTION, SCENE_CAMERA_SECTION],
];

/** The instruction as it reads in `mode`. Scans every pair and swaps whichever
 *  side is present, which makes this its own inverse and a no-op on text that
 *  carries neither side. */
export function applyInstructionMode(
  instruction: string,
  mode: ImageInstructionMode,
): string {
  let out = instruction;
  PERSPECTIVE_PAIRS.forEach(([pov, scene], index) => {
    if (mode === "scene") {
      if (out.includes(pov)) out = out.replace(pov, () => scene);
      return;
    }
    if (out.includes(scene)) out = out.replace(scene, () => pov);
    // …and the wording that was current before, which is what a document written
    // then actually holds. ONE-WAY on purpose: a document switched back to Scene
    // gets today's text.
    const legacy = LEGACY_SCENE_SIDES[index];
    if (legacy !== undefined && out.includes(legacy))
      out = out.replace(legacy, () => pov);
  });
  // The FUNCTION form of `replace` is deliberate: a string replacement treats
  // `$&`, `$1` and `` $` `` in the replacement as capture patterns, and the
  // instruction text is not something to re-interpret.
  return out;
}

/** Whether any perspective passage is present, i.e. whether the mode means
 *  anything for this instruction. The preset editor says so when it does not. */
export function instructionModeApplies(instruction: string): boolean {
  return PERSPECTIVE_PAIRS.some(([pov, scene], index) => {
    const legacy = LEGACY_SCENE_SIDES[index];
    return (
      instruction.includes(pov) ||
      instruction.includes(scene) ||
      // `legacy !== undefined` rather than a bare truthiness test: `includes("")`
      // is true, so an out-of-range entry would make this claim everything applies.
      (legacy !== undefined && instruction.includes(legacy))
    );
  });
}

export const DEFAULT_IMAGE_GENERATION_SETTINGS: ImageGenerationSettings = {
  instruction: DEFAULT_IMAGE_PROMPT_INSTRUCTION,
  // POV is what every shipped preset has always been; switching is the user's move.
  instructionMode: "pov",
  positivePrefix: "anime style",
  negativePrefix:
    "lowres, worst quality, low quality, normal quality, blurry, out of focus, jpeg artifacts, " +
    "bad anatomy, deformed, bad proportions, poorly drawn face, long neck, malformed limbs, " +
    "missing limbs, extra limbs, extra arms, extra legs, bad hands, extra fingers, extra digits, " +
    "fewer digits, missing fingers, fused fingers, mutated hands, duplicate, text, dialogue, " +
    "speech bubble, thought bubble, caption, subtitles, comic, comic panel, panel layout, " +
    "multiple views, 4koma, storyboard, split screen, collage, border, watermark, signature, username, " +
    "artist name, logo, web address, patreon username, twitter username, stamp, photorealistic, " +
    "realistic, 3d, cgi",
  promptCharacterLimit: IMAGE_PROMPT_CHARACTER_LIMIT,
  includeState: true,
  includeCast: true,
  historyMessages: IMAGE_HISTORY_MESSAGES,
  includePreviousAnswer: false,
};

