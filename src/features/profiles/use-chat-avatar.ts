import { avatarMedia, avatarSource } from "../../shared/avatar-source";
import { useAvatarAnimation } from "./use-avatar-preview";

type Media = (url: string, size?: "small") => string | undefined;

/** Play the uploaded loop in an active response or expanded profile. Other
 * views use the cached thumbnail.
 * The resolver binds both URLs to this community's normal media access. */
export function useChatAvatar(
  value: unknown,
  media: Media | undefined,
  responding: boolean,
) {
  const still = avatarMedia(value, media);
  const animation = useAvatarAnimation(
    responding && media ? avatarSource(value) : undefined,
    undefined,
    media,
  );
  return animation ?? still;
}
