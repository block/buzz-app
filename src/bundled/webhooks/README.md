# Integrations

Shows messages posted by a community's integrations as cards, so an incident or alert is easy to scan.

## Getting started

1. When an integration posts a PagerDuty incident, a Datadog monitor alert or a Buildkite completion, it appears as a card with its status, title and details.
2. Choose a title or action marked ↗ to open it at the source. Hover to see the destination. When a simple alert's only action repeats the title link, its label appears in the title's hover hint.

Other integrations can post their own cards by describing a layout of headers, text, fields and actions.

## Action buttons

A `card-layout` with `"version": "2"` can put a button in an `actions` block, next to its links. The item has a `label`, `"type": "button"` and an `action` with an `id` and an object `payload`:

```json
{
  "type": "button",
  "label": "Acknowledge",
  "action": {
    "id": "pagerduty.incident.acknowledge",
    "payload": { "incidentId": "PABC123" }
  }
}
```

Buzz writes the button's text itself from the action, such as **Acknowledge**, and shows the button only when the card has a single header and its `reference` is the button's incident, so a card can't name one operation or incident and submit another. The `label` is not shown, and a button whose action Buzz can't describe is left out. Buzz describes `pagerduty.incident.acknowledge` and `pagerduty.incident.resolve`, each with a payload of only an `incidentId`.

Choosing the button sends the action to the sign-in server of the community the card is in, as the person who chose it. The server decides whether that action is allowed and runs it with their own connection to the provider. The card shows whether it was applied, and links to where to connect an account when one is missing.

The PagerDuty preset shows **Acknowledge** on a triggered incident and **Resolve** on an acknowledged one. A webhook created earlier keeps its message data expression; edit it to add the buttons. Buttons need Buzz desktop and a community whose own sign-in server offers actions; elsewhere they are shown disabled or report that actions aren't available. If Buzz can't tell whether an action was applied, it says so rather than suggesting another try.

## Which messages become cards

Only a message signed by an integration source: a profile that carries the `buzz:integration-source` tag and has a verified owner. The same data from anyone else, and any forwarded message, is shown as an ordinary message.

Cards read the message's signed `message-data` tag. Text is shown as text, and links must be `https` without embedded credentials.

## Channel subscriptions

On Buzz desktop in a community with a webhook gateway, open **Integrations** in the channel header. Each row shows a sender, its verified owner when available and what it posts. Channel managers can choose **Add integration** and search by name, owner or public key.

The list shows your own integrations and ones listed for reuse. Choose **Show all integrations** for the rest, and check with the owner before adding one of those.

Check the owner and sender key. Buzz uses the service from a registration it has seen in this session. For other senders, the name can suggest a logo and filters. Use **Change service** to correct a suggestion. If Buzz can’t identify the service, choose one to see its filters.

For Buildkite, enter pipeline names or paste pipeline or build links. Press Enter after each or paste several separated by commas or new lines. Remove a pipeline with its ×. One exact branch and build result apply to every pipeline in the list. The default is failed builds on any branch. A blocked build matches the blocked filter even if its state is passed.

For GitHub, enter the owner/repository and choose an event. For PagerDuty, choose events, services, teams and urgency. **All events** skips filters. **Advanced** opens a CEL expression. A saved custom expression reopens in Advanced.

Check the delivery summary and choose **Add to channel**. This adds the sender as a member. The relay checks its invitation policy. To change the updates, choose **Edit** on the integration’s row, adjust the fields and choose **Save changes**. **Remove** removes the sender and deletes the subscription. Existing messages stay. A deleted integration’s row says it no longer posts and only offers **Remove**.

## Creating a webhook

Open **Integrations → New integration** or use **Create an integration** in Settings → Shortcuts. Check for an existing connection first.

Buzz creates a sender under your account. You manage the integration’s settings, secret and deletion.

Channels subscribe by default. To let each request choose its channel, enable caller routing under **Advanced** before creation. Custom webhooks use `payload.channel_id`. Gateways with name lookup enabled can resolve `channel_name` when `channel_id` is absent. Routing cannot change after creation.

Eligible channels can subscribe to all events, so limit them at the service.

## Listing for reuse

Choose **List for reuse** when you create an integration, or turn it on later on the integration’s page. It’s off by default, which only keeps the integration out of other people’s default list. It’s for integrations other channels can filter for themselves, so webhooks that choose their own destination don’t offer it.

The setting is the sender’s own `channel_add_policy` (kind 10100), which its community’s sign-in server signs. Only an explicit `anyone` counts as listed. A sender that never set one can still be added by anyone, but is listed only under **Show all integrations**. Turning the setting off saves `owner_only`, so other people can’t add the sender to more channels or start a DM with it. The add form warns them, but the relay decides, since an owner can give a group admin access. Channels that already use it keep it.

## Testing and cleanup

For any integration with channel subscriptions, choose **Create test channel** in **Verify** or on the integration’s page. Buzz checks that the new channel is private and set to archive after a day of inactivity, adds the sender and subscribes to all its events. Trigger a real event at the provider. The first post signed by that sender completes Verify. If your sign-in lacks channel controls, add the sender to a private channel manually. A webhook that chooses its own destination needs a valid channel in the request.

Keep Buzz open during the test. Before subscribing, Buzz saves the test channel ID, generated name and phase on this device. After a restart, Buzz checks the signed-in account’s integrations and the private channel’s identity, ownership and roster before resuming. A successful deletion clears the saved test, and so does finding that the channel was archived or deleted, or that the integration is gone. When the first post arrives, Buzz displays it, removes the sender and subscription, and deletes the temporary channel. You can also choose **End test and delete channel** while waiting. If cleanup fails, use **Retry cleanup**. The integration stays active. To stop deliveries everywhere, disable the webhook at the service and confirm **Delete integration** in Buzz. This only archives the sender if you own it and archiving is available.

## Provider setup

For **GitHub**, choose a signing secret in Buzz and use the same value in GitHub. The preset posts the event type and the repository name when available.

When you start a new integration, Buzz asks the community's gateway which providers it supports and when each needs a signing secret. The form offers providers that both the gateway and the app support. An older gateway that returns `404` for `GET /v1/providers` gets the legacy choices of PagerDuty, GitHub and Custom. Viewing or editing existing integrations and channel subscriptions doesn’t load this list, so they keep working if discovery fails or a provider disappears.

For **Buildkite**, create the webhook and use its URL in a [Buildkite webhook notification](https://buildkite.com/docs/apis/webhooks/pipelines). Enable HMAC signatures, select only `build.finished` and choose the pipelines there. Save the webhook token as the signing secret in Buzz. To finish later, reopen the webhook and choose **Reset secret**.

Verify delivery by completing a build in a pipeline that posts to a subscribed channel. A new integration returns HTTP 409 until you save the token. A signed ping then returns HTTP 400 because the gateway accepts only `build.finished`. The preset posts one card per completion, even when no jobs ran. Select the pipeline title to open the build. Paused builds show **Blocked** even when their state is `passed`.

Under **Advanced**, enter a **Message data expression** to preview the card. Choose **Edit sample payload** to try your own JSON. For GitHub, enter the `X-GitHub-Event` header value in **GitHub event name**. The preview combines it with the payload’s `action` when present, so `pull_request` and `opened` give `event.type` the value `pull_request.opened`. The preview runs locally, keeps the sample out of the webhook settings and disables links and action buttons.

Open a webhook you own and choose **Edit expressions** to change its message, message data, group ID, or caller-selected channel expression. Clear the message expression to use the gateway's default, or clear the group ID to post each delivery as a new message. The gateway sets the provider, delivery mode and group action at creation.

To replace a signing secret, set the new secret with the provider, then open your webhook and choose **Reset secret**. Saving replaces the old secret immediately.
