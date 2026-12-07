import { useEffect, useState } from "react";
import { displayTitle } from "../../../../engine/characterCards";
import type { CharacterTemplate } from "../../../../schemas";
import {
  buildImageUrl,
  getCharacterAvatarUrl,
  getPersonaAvatarUrl,
} from "../../../api";
import { cn } from "../../../utils/cn";

export type CharacterAvatarVariant =
  | "portrait"
  | "list"
  | "grid"
  | "chip"
  | "cover-tile"
  | "custom";

export type CharacterAvatarProps = {
  template?:
    | CharacterTemplate
    | (Pick<CharacterTemplate, "id"> & {
        name?: string;
        cardVersion?: number;
        version?: number;
        avatarUpdatedAt?: number;
        format?: string;
      });
  persona?: {
    id: string;
    name?: string;
    avatarUpdatedAt?: number;
  };
  /** Optional playthrough-local portrait file ("<sha256>.<ext>") that overrides the global library avatar. */
  avatarFile?: string;
  playthroughId?: string;
  variant?: CharacterAvatarVariant;
  type?: "portrait" | "profile" | "original";
  className?: string;
  alt?: string;
  size?: number | string;
};

const PLACEHOLDER_BASE =
  "flex items-center justify-center bg-accent-subtle text-accent-highlight font-semibold";

const IMG_VARIANT_CLASSES: Record<CharacterAvatarVariant, string> = {
  portrait:
    "card-portrait-avatar w-full h-full object-cover object-top border-0 rounded-none block shrink-0 bg-elevated",
  list: "card-list-avatar w-[72px] h-[108px] min-w-[72px] min-h-[108px] aspect-[2/3] rounded-surface object-cover object-top shrink-0 border border-border-subtle bg-canvas block",
  grid: "card-grid-thumb w-full h-full aspect-square object-cover border-0 rounded-none block shrink-0 bg-elevated",
  chip: "selected-cast-avatar size-6 min-w-6 min-h-6 rounded-full object-cover border-0 text-[0.72rem] leading-none shrink-0 block bg-elevated",
  "cover-tile": "cover-art-tile-img block object-cover shrink-0 bg-elevated",
  custom:
    "block object-cover shrink-0 bg-elevated size-11 rounded-surface border border-border-light",
};

const PLACEHOLDER_VARIANT_CLASSES: Record<CharacterAvatarVariant, string> = {
  portrait:
    "card-portrait-avatar w-full h-full text-[3.5rem] border-0 rounded-none",
  list: "card-list-avatar w-[72px] h-[108px] min-w-[72px] min-h-[108px] aspect-[2/3] text-[1.8rem] rounded-surface border border-accent/30 shrink-0",
  grid: "card-grid-thumb w-full h-full aspect-square text-[2.5rem] border-0 rounded-none",
  chip: "selected-cast-avatar size-6 min-w-6 min-h-6 rounded-full border-0 text-[0.72rem] leading-none shrink-0",
  "cover-tile": "cover-art-tile-img",
  custom: "size-11 rounded-surface border border-accent/30 text-[1.15rem]",
};

/**
 * Unified CharacterAvatar base component.
 * Supports semantic variants:
 * - "portrait": Full 2:3 portrait crop focused on character
 * - "list": 72x108 2:3 framed 1:1 profile thumbnail
 * - "grid": 1:1 square profile thumbnail
 * - "chip": 24x24 compact round avatar
 * - "cover-tile": one tile of a cast collage cover — fills its cell, no frame of its own
 * - "custom": Custom user-styled container
 */
export function CharacterAvatar({
  template,
  persona,
  avatarFile,
  playthroughId,
  variant = "portrait",
  type,
  className,
  alt,
  size,
}: CharacterAvatarProps) {
  const [failed, setFailed] = useState(false);

  // Determine avatar type based on variant if not explicitly provided
  const effectiveType: "portrait" | "profile" | "original" =
    type ?? (variant === "portrait" ? "portrait" : "profile");

  const displayName = persona
    ? persona.name || "Persona"
    : template
      ? displayTitle(template as CharacterTemplate)
      : alt || "?";
  const fallbackLetter = displayName.trim().charAt(0).toUpperCase() || "?";
  const entityId = persona?.id ?? template?.id ?? "";
  const entityUpdatedAt = persona?.avatarUpdatedAt ?? template?.avatarUpdatedAt;

  // Reset fallback if template/persona or avatar timestamp changes
  useEffect(() => {
    setFailed(false);
  }, [entityId, entityUpdatedAt, effectiveType, avatarFile, playthroughId]);

  const style = size !== undefined ? { width: size, height: size } : undefined;

  if (failed || (!persona && !template && !avatarFile)) {
    return (
      <div
        data-variant={variant}
        className={cn(
          "avatar-placeholder",
          PLACEHOLDER_BASE,
          PLACEHOLDER_VARIANT_CLASSES[variant],
          className,
        )}
        style={style}
        aria-label={alt ?? displayName}
      >
        {fallbackLetter}
      </div>
    );
  }

  const src = persona
    ? getPersonaAvatarUrl(
        persona.id,
        effectiveType === "original" ? "portrait" : effectiveType,
        persona.avatarUpdatedAt,
      )
    : avatarFile
      ? buildImageUrl(avatarFile, playthroughId)
      : getCharacterAvatarUrl(
          template!.id,
          effectiveType,
          template!.avatarUpdatedAt,
        );

  return (
    <img
      data-variant={variant}
      className={cn("library-avatar", IMG_VARIANT_CLASSES[variant], className)}
      src={src}
      alt={alt ?? displayName}
      style={style}
      onError={() => setFailed(true)}
    />
  );
}
