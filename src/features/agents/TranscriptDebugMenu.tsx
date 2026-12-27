import { SlidersHorizontalIcon } from "../../shared/design-system/icons";
import { ChoiceRow } from "../../shared/design-system/ui/ChoiceRow";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import {
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRoot,
  MenuTrigger,
} from "../../shared/design-system/ui/Menu";
import {
  setTranscriptView,
  type TranscriptView,
  useTranscriptChoice,
} from "./transcript-view";

const CHOICES: readonly Readonly<{
  view: TranscriptView;
  label: string;
  description: string;
}>[] = [
  {
    view: "summary",
    label: "Summary",
    description: "Recent replies open, work grouped",
  },
  {
    view: "thinking",
    label: "Thinking",
    description: "Thoughts and replies open, tools closed",
  },
  {
    view: "expanded",
    label: "Expand all",
    description: "Tool inputs and outputs too",
  },
  {
    view: "collapsed",
    label: "Collapse all",
    description: "Headings only",
  },
];

/** How much of each step a transcript shows, for debugging an agent. */
export function TranscriptDebugMenu() {
  const { view } = useTranscriptChoice();
  return (
    <MenuRoot>
      <MenuTrigger
        render={
          <IconButton
            hint="familiar"
            aria-label="Debug options"
            title="Debug options"
            icon={<SlidersHorizontalIcon size="1rem" aria-hidden="true" />}
          />
        }
      />
      <MenuPopup align="end" aria-label="Debug options">
        <MenuRadioGroup value={view}>
          <MenuGroupLabel>Transcript steps</MenuGroupLabel>
          {CHOICES.map((choice) => (
            <MenuRadioItem
              key={choice.view}
              value={choice.view}
              label={choice.label}
              closeOnClick
              // Not the group's change: choosing the same view again puts back
              // the steps the reader has opened or closed since.
              onClick={() => setTranscriptView(choice.view)}
            >
              <ChoiceRow
                label={choice.label}
                description={choice.description}
              />
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </MenuRoot>
  );
}
