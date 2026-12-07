import type { InitGoal } from "@velloo/protocol/init";

type GoalOption = { value: InitGoal; label: string; hint: string };

const SAMPLE: GoalOption = {
  value: "sample",
  label: "Explore the welcome sample",
  hint: "A travel app with imagery, dark mode and three agentic trip explorations",
};

/**
 * The starts on offer, the first one picked. In an app every one of them
 * begins with the setup, so starting blank there is the setup alone — offered
 * as that, last. A sketchbook there is how each start is explored, chosen
 * with it, so it is not a start of its own. With no app (an empty repo, or a backend with no frontend) there is
 * nothing to set up: a new product starts by finding its look in a
 * sketchbook, and a running site is the only real input left.
 */
export function goalOptions(hasApp: boolean): GoalOption[] {
  if (!hasApp) {
    return [
      {
        value: "sketchbook",
        label: "Start a new site in a sketchbook",
        hint: "Describe it to your agent, then pick a direction from mood boards and page mocks",
      },
      {
        value: "capture-site",
        label: "Design from a live site",
        hint: "A browser window opens so you can sign in and capture pages",
      },
      SAMPLE,
      {
        value: "blank",
        label: "Start blank",
        hint: "An empty canvas — you and your agent build from nothing",
      },
    ];
  }
  return [
    {
      value: "redesign-screen",
      label: "Redesign a page",
      hint: "One of your pages, or a new one — explored in a sketchbook of directions and mocks",
    },
    {
      value: "custom",
      label: "Design something new",
      hint: "Describe what you need; your agent writes the brief and you pick from directions",
    },
    {
      value: "redesign-component",
      label: "Redesign a component",
      hint: "One region or widget — try directions for it, the rest of the page kept",
    },
    {
      value: "capture-site",
      label: "Capture a page",
      hint: "Open your app in a browser, sign in if needed and capture a page — then redesign it",
    },
    SAMPLE,
    {
      value: "setup",
      label: "Just set Velloo up",
      hint: "Find your components, theme and fonts, then propose your design language",
    },
  ];
}
