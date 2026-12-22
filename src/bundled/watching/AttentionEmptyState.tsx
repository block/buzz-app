import { EmptyState } from "../../shared/design-system/ui/EmptyState";
import { AttentionSonar } from "./AttentionSonar";

export function AttentionEmptyState({
  action,
  name,
  picture,
  community,
}: {
  action?: React.ReactNode;
  name: string;
  picture?: string | undefined;
  community?: string | undefined;
}) {
  return (
    <section aria-label="Start watching">
      <EmptyState
        action={action}
        icon={
          <AttentionSonar
            name={name}
            picture={picture}
            community={community}
            size="large"
            hints
          />
        }
        title="Attention"
        description={`Attention lets ${name} watch for messages and updates across Buzz, then act or notify you based on your instructions. Send ${name} a message to get started.`}
      />
    </section>
  );
}
