import type { ComponentProvider, FrameworkAdapter } from "@velloo/provider";

/**
 * The component a tree Velloo builds itself (a new screen's root, a preview's
 * centering frame) is made of: the library's `Card`, or — for a library whose
 * card is a compound (Chakra 3's `Card.Root`) — its element component.
 */
export function surfaceComponent(provider: ComponentProvider): string {
  if ("Card" in provider.registry) return "Card";
  return (provider as FrameworkAdapter).elementComponent ?? "Box";
}
