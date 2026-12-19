import { msg } from "@lingui/core/macro";
import {
  ChartBarIcon,
  ChatsCircleIcon,
  CodeIcon,
  FileTextIcon,
  ListChecksIcon,
  MagnifyingGlassIcon,
  PaletteIcon,
  PuzzleIcon,
  RobotIcon,
  SmileyIcon,
  UsersIcon,
} from "../shared/design-system/icons";

const otherPluginCategory = {
  id: "other",
  label: msg`Other`,
  description: msg`Explore the plugins that come with Buzz.`,
  icon: PuzzleIcon,
} as const;

// Keep the catch-all after named categories regardless of catalog size.
export function categoryRank(id: string, count: number) {
  return id === otherPluginCategory.id ? -1 : count;
}

export const pluginCategoryDefinitions = [
  {
    id: "catch-up",
    label: msg`Search & catch up`,
    description: msg`Find conversations, follow threads, and see what you missed.`,
    icon: MagnifyingGlassIcon,
  },
  {
    id: "messaging",
    label: msg`Communication`,
    description: msg`Write or translate messages, share reactions, or talk with someone.`,
    icon: ChatsCircleIcon,
  },
  {
    id: "docs-files",
    label: msg`Documents`,
    description: msg`Create or open docs, wikis, and files.`,
    icon: FileTextIcon,
  },
  {
    id: "tasks-projects",
    label: msg`Work management`,
    description: msg`Plan projects, track issues, and follow up on tasks.`,
    icon: ListChecksIcon,
  },
  {
    id: "agents",
    label: msg`Agents`,
    description: msg`Set up agents and manage their work.`,
    icon: RobotIcon,
  },
  {
    id: "engineering",
    label: msg`Engineering`,
    description: msg`Build, review, deploy, or operate software.`,
    icon: CodeIcon,
  },
  {
    id: "data-insights",
    label: msg`Analytics`,
    description: msg`Find datasets, run queries, chart results, and monitor metrics.`,
    icon: ChartBarIcon,
  },
  {
    id: "people-communities",
    label: msg`Community`,
    description: msg`Find people, join channels, and manage membership.`,
    icon: UsersIcon,
  },
  {
    id: "customize",
    label: msg`Customization`,
    description: msg`Change how Buzz looks, organize your sidebar, and choose how messages appear.`,
    icon: PaletteIcon,
  },
  {
    id: "just-for-fun",
    label: msg`Just for fun`,
    description: msg`Add playful touches to your chats and the rest of Buzz.`,
    icon: SmileyIcon,
  },
  otherPluginCategory,
] as const;

// Installed plugins may still publish the original discovery categories.
const legacyCategories = new Map<
  string,
  (typeof pluginCategoryDefinitions)[number]["id"]
>([
  ["communication", "messaging"],
  ["agent-tools", "agents"],
  ["developer-tools-and-integrations", "engineering"],
  ["people-and-communities", "people-communities"],
]);

export function pluginCategory(category: string | undefined) {
  const key = legacyCategories.get(category ?? "") ?? category;
  return (
    pluginCategoryDefinitions.find(({ id }) => id === key) ??
    otherPluginCategory
  );
}
export const pluginCategoryIcon = (id: string | undefined) =>
  pluginCategory(id).icon;
export const pluginCategoryLabel = (id: string) => pluginCategory(id).label;
