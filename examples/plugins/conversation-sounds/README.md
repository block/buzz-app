# Conversation sounds

An installable external plugin that uses the notification sound-selection API.
The conversation-details dropdowns, previews and saved personal choices all
live in this one plugin. The host API and its complete consumer can be reviewed
in the same change; this folder is **not bundled, installed or enabled by Buzz**.

## Requirements

Use a Buzz build that provides `notifications.soundNames`, `soundSelector` and
`previewSound`, `conversation.registerDetailsRow`, and the host's shared controls.
An older host reports a compatibility error instead of offering settings that
cannot work. Copying these files into an older installation does not add the
missing host API.

## Getting started

1. On a supporting build, open **Settings → Plugins → Manage plugins → Add**
   and use **Browse** to select this folder. Alternatively, add the Git
   repository and revision containing this folder, then select
   `examples/plugins/conversation-sounds`.
2. Review, install and enable **Conversation sounds**. No command, network or
   file grants are requested. Like other Buzz plugins, it runs as trusted,
   unsandboxed code.
3. Open the channel or DM itself and use the **top-right actions menu**.
   For a channel, choose **View channel details**, then **Custom channel sound**
   below Members. For a DM, choose **View chat details**, then **Notification
   sound** below Members. Pick a bundled sound; changes apply immediately and
   preview it. There is no separate sound Settings page or conversation picker.
4. Choose **Use default** to remove only that conversation's override and follow
   the existing notification-category defaults. Global **Settings → Notifications**
   is unchanged.

Choices are personal to the current account and device, separated by community
and conversation. They do not sync to other people or devices. If a save fails,
the choice remains active for the current plugin session with **Retry saving**
and **Reload saved choices** actions. Invalid or retired saved sounds fall back
to the normal sound. Disabling the plugin restores normal notification sounds;
re-enabling keeps successfully saved choices.

## Notification rules

A chosen sound replaces all eligible notification sounds from that conversation,
including ordinary posts, mentions and thread replies. This plugin sends no
additional alerts and adds no relay reads. Mute, disabled categories, a category set to
Silent, master notifications and the global Sound switch remain authoritative.
There is no separate Silent option in the picker: use Buzz's existing Mute.
Previews respect master notifications/Sound, stop when the details close or the
conversation/account/community changes, and send no OS notification.

## Development

`manifest.json` and the self-contained `plugin.js` are the entire runtime package:
no build step, imports, assets or host patching. The host provides React and UI.
The source is an external reference consumer, not an app startup registration.

From the repository root with its pinned tools:

```sh
bin/pnpm exec vitest run src/features/notifications src/plugins/author.test.mjs src/plugins/conversation-sounds.test.mjs
bin/pnpm test:browser conversation-sounds.spec.mjs --project chromium --project webkit --no-deps
```

The integration suite loads this exact plugin through the real runtime and host
notification service, including a signed incoming channel message through the real
relay owner and notification producer. That case checks a choice saved in details
against the producer's independently normalized community target, then checks
category fallback after reset. The browser journey uses sample data and controls
OS Notification and WebAudio device boundaries. Passing it is not proof of actual
native banners or audible playback; those still require manual acceptance on a
supporting build. Marketplace listing is separate from checking in this folder.
