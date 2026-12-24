import type { Playthrough } from "../../../../../schemas";
import { buildImageUrl, getCharacterAvatarUrl } from "../../../../api";
import {
  AvatarBadge,
  Badge,
  Card,
  Icon,
  Stack,
  StatusMessage,
  Text,
} from "../../../base";

export type JournalCastCardProps = {
  playthrough: Playthrough;
};

/**
 * Now-tab Dramatis Personae roster card showing active in-scene and off-screen characters.
 */
export function JournalCastCard({ playthrough }: JournalCastCardProps) {
  return (
    <Card
      as="section"
      variant="elevated"
      padding="sm"
      layout="column"
      fullWidth
    >
      <Stack
        direction="row"
        align="center"
        justify="between"
        gap="xs"
        fullWidth
      >
        <Stack direction="row" align="center" gap="xs">
          <Icon name="Users" size={15} />
          <Text
            as="h3"
            variant="label"
            size="xs"
            weight="semibold"
            tone="secondary"
            uppercase
          >
            Dramatis Personae
          </Text>
        </Stack>
        <Badge variant="neutral" size="xs" pill>
          {playthrough.characters.length} persons
        </Badge>
      </Stack>

      {playthrough.characters.length === 0 ? (
        <StatusMessage variant="inline" tone="neutral" icon="UserX">
          No cast or characters encountered yet
        </StatusMessage>
      ) : (
        <Stack direction="column" align="stretch" gap="xs" fullWidth>
          {playthrough.characters.map((c) => {
            const isActive = (playthrough.activeCharacters ?? []).includes(
              c.id,
            );
            const localTpl = c.templateId
              ? playthrough.characterTemplates.find(
                  (t) => t.id === c.templateId,
                )
              : undefined;
            const avatarSrc = c.avatarFile
              ? buildImageUrl(c.avatarFile, playthrough.id)
              : c.templateId
                ? getCharacterAvatarUrl(
                    c.templateId,
                    "profile",
                    localTpl?.avatarUpdatedAt,
                  )
                : undefined;
            return (
              <Card key={c.id} variant="panel" padding="xs" fullWidth>
                <Stack direction="row" align="start" gap="sm" fullWidth>
                  <AvatarBadge
                    src={avatarSrc}
                    name={c.name}
                    icon="User"
                    size="sm"
                  />
                  <Stack
                    direction="column"
                    align="stretch"
                    gap="2xs"
                    flex1
                    fullWidth
                  >
                    <Stack
                      direction="row"
                      align="center"
                      justify="between"
                      gap="xs"
                      wrap
                      fullWidth
                    >
                      <Stack direction="row" align="center" gap="xs" wrap>
                        <Text
                          as="strong"
                          size="xs"
                          weight="semibold"
                          title={c.name}
                        >
                          {c.name}
                        </Text>
                        {c.storyRole ? (
                          <Badge
                            variant="neutral"
                            size="xs"
                            title={`Role: ${c.storyRole}`}
                          >
                            {c.storyRole}
                          </Badge>
                        ) : null}
                      </Stack>
                      <Badge
                        variant={isActive ? "success" : "neutral"}
                        size="xs"
                        pill
                      >
                        {isActive ? "● In Scene" : "○ Off-Screen"}
                      </Badge>
                    </Stack>
                    {c.description ? (
                      <Text as="p" size="xs" tone="muted" leading="snug">
                        {c.description}
                      </Text>
                    ) : c.memorySummary ? (
                      <Text as="p" size="xs" tone="muted" leading="snug">
                        {c.memorySummary}
                      </Text>
                    ) : null}
                  </Stack>
                </Stack>
              </Card>
            );
          })}
        </Stack>
      )}
    </Card>
  );
}
