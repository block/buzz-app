import {
  ChatsCircleIcon,
  CodeIcon,
  ListChecksIcon,
  PuzzleIcon,
  RobotIcon,
  UsersIcon,
  WrenchIcon,
} from "../shared/design-system/icons";

export const pluginCategoryDefinitions = [
  {
    id: "communication",
    label: "Communication",
    description: "Catch up on conversations and share ideas by text or voice.",
    icon: ChatsCircleIcon,
  },
  {
    id: "agents",
    label: "Agents",
    description:
      "Set up agents, bring them into chats, and manage their sessions.",
    icon: RobotIcon,
  },
  {
    id: "agent-tools",
    label: "Agent tools",
    description: "Give agents new skills and track their work as it happens.",
    icon: WrenchIcon,
  },
  {
    id: "developer-tools-and-integrations",
    label: "Developer tools & integrations",
    description:
      "Connect your tools to review code, query data, and monitor releases.",
    icon: CodeIcon,
  },
  {
    id: "people-and-communities",
    label: "People & communities",
    description: "Find out who’s who and manage access to your community.",
    icon: UsersIcon,
  },
  {
    id: "productivity",
    label: "Productivity",
    description:
      "Find files and messages, organize work, and customize your workspace.",
    icon: ListChecksIcon,
  },
] as const;

export function pluginCategoryIcon(category: string | undefined) {
  return (
    pluginCategoryDefinitions.find(({ id }) => id === category)?.icon ??
    PuzzleIcon
  );
}

export function pluginCategoryLabel(category: string) {
  if (category === "other") return "Other";
  return (
    pluginCategoryDefinitions.find(({ id }) => id === category)?.label ??
    category.replaceAll("-", " ")
  );
}
