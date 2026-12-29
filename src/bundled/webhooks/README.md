# Webhooks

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

Where the community runs a webhook gateway, a channel's header has a Webhooks button. It lists the integrations that post into the channel and lets a channel manager subscribe one, filter what it posts, or remove it.

Choose an integration by name and owner, then choose a filter. Channels see the public sender profile. They don't get the owner's provider settings or URL. Choose the matching service. For Buildkite, paste the pipeline URL or slug, optionally enter an exact branch, and choose a result. The default is failures. A blocked build matches the blocked filter even if its state is passed. For GitHub, enter the owner/repository and choose an event. For PagerDuty, filter by event, service, team and urgency. **All events** is explicit. Existing custom expressions remain editable.

Subscribing adds the sender as a channel member. The relay checks its invitation policy. Unsubscribing removes the sender from the channel and deletes the subscription.

## Creating a webhook

On Buzz desktop, open **Webhooks → New webhook** or use **Create a webhook** in Settings → Shortcuts. Check for an existing integration before creating one. Connect the service once and give channel managers **Copy channel instructions**. Limit events at the service to what subscribing channels may see. A manager can choose all events.

- **Reusable integration** creates a sender under your account through the community’s sign-in server. For a centrally managed sender, choose **Use an existing shared agent** and paste its public key. A community operator must provision the source agent and [authorize the registration on the gateway](https://github.com/block/buzz/tree/main/crates/buzz-webhook-gateway). The registering admin manages the webhook. Entering a public key grants no rights.
- **Live test** creates a real webhook with a `Test - ` prefix on its sender. Channel managers can turn on **Show tests** to find it. The prefix is only a naming convention. Older tests without it remain in the regular list. Limit events at the provider before connecting.

For a channel-based live test, choose **Create test channel** in **Verify**. Buzz checks that the new channel is private and set to archive after one day of inactivity, adds the sender and subscribes to all of its events. Trigger a real event at the provider. The first post signed by the sender appears in setup. If your sign-in lacks channel or subscription controls, subscribe a private channel manually. A webhook that chooses its own destination needs a valid channel in the request.

Disable the test webhook at the provider first. **End test** removes the sender and subscription and archives the channel. Messages remain in the archive. Choose **View webhook → Delete** to remove the registration separately.

An agent without a verified owner posts plain text. Check invitation restrictions before sharing the setup instructions. Deleting a registration only archives its source if you own the agent and archiving is available.

For **GitHub**, choose a signing secret in Buzz and use the same value in GitHub. The preset posts the event type and the repository name when available.

To offer Buildkite during creation, set `BUZZ_BUILDKITE_RELAYS` when building the app to a space- or comma-separated list of community origins (for example, `https://relay.example.org`). Add a community only after every gateway replica supports signed Buildkite deliveries. The default is an empty list. Existing integrations remain manageable. A future gateway capability response could replace this build-time list.

For **Buildkite**, create the webhook and use its URL in a [Buildkite webhook notification](https://buildkite.com/docs/apis/webhooks/pipelines). Enable HMAC signatures, select only `build.finished` and choose the pipelines there. Save the webhook token as the signing secret in Buzz. To finish later, reopen the webhook and choose **Reset secret**.

Verify delivery by completing a build in a pipeline that posts to a subscribed channel. A ping signed with the new token returns HTTP 401 before you save it and HTTP 400 afterward because the gateway accepts only `build.finished`. The preset posts one card per completion, even when no jobs ran. Select the pipeline title to open the build. Paused builds show **Blocked** even when their state is `passed`.

Under **Advanced formatting**, enter a **Message data expression** to preview the card. Choose **Edit sample payload** to try your own JSON. For GitHub, enter the `X-GitHub-Event` header value in **GitHub event name**. The preview combines it with the payload’s `action` when present, so `pull_request` and `opened` give `event.type` the value `pull_request.opened`. The preview runs locally, keeps the sample out of the webhook settings and disables links and action buttons.

Open a webhook you own and choose **Edit expressions** to change its message, message data, group ID, or caller-selected channel expression. Clear the message expression to use the gateway's default, or clear the group ID to post each delivery as a new message. The gateway sets the provider, delivery mode and group action at creation.

To replace a signing secret, set the new secret with the provider, then open your webhook and choose **Reset secret**. Saving replaces the old secret immediately.
