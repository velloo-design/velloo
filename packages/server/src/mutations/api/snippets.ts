import type { Result } from "@velloo/result";
import { tracked } from "../../activity.ts";
import {
  type AddSnippetArgs,
  type AddSnippetResult,
  addSnippet as addSnippetImpl,
} from "../add-snippet.ts";
import { unlessArchived } from "../archived.ts";
import type { MutationContext } from "../context.ts";
import { withScreenLock, withSnippetLock } from "../context.ts";
import type { MutationError } from "../errors.ts";
import {
  type InstantiateSnippetArgs,
  type InstantiateSnippetResult,
  instantiateSnippet as instantiateSnippetImpl,
} from "../instantiate-snippet.ts";
import { applyProxy } from "../proxies.ts";
import {
  type RemoveSnippetArgs,
  type RemoveSnippetResult,
  removeSnippet as removeSnippetImpl,
} from "../remove-snippet.ts";
import {
  type UpdateSnippetArgs,
  type UpdateSnippetResult,
  updateSnippet as updateSnippetImpl,
} from "../update-snippet.ts";
import {
  type UpdateSnippetArgsArgs,
  type UpdateSnippetArgsResult,
  updateSnippetArgs as updateSnippetArgsImpl,
} from "../update-snippet-args.ts";

export function addSnippet(
  ctx: MutationContext,
  args: AddSnippetArgs,
): Promise<Result<AddSnippetResult, MutationError>> {
  return tracked(
    ctx,
    "add_snippet",
    (v) => ({ snippetId: v.snippetId }),
    async () => {
      const added = await withSnippetLock(ctx.folder, args.id ?? args.name, () =>
        addSnippetImpl(ctx, args),
      );
      if (added.ok) await applyProxy(ctx, added.value.snippetId, undefined);
      return added;
    },
  );
}
export function updateSnippet(
  ctx: MutationContext,
  args: UpdateSnippetArgs,
): Promise<Result<UpdateSnippetResult, MutationError>> {
  return tracked(ctx, "update_snippet", { snippetId: args.snippetId }, async () => {
    const previous = ctx.folder.snippets.get(args.snippetId)?.proxyFor;
    const updated = await withSnippetLock(ctx.folder, args.snippetId, () =>
      updateSnippetImpl(ctx, args),
    );
    if (updated.ok) await applyProxy(ctx, args.snippetId, previous);
    return updated;
  });
}
export function removeSnippet(
  ctx: MutationContext,
  args: RemoveSnippetArgs,
): Promise<Result<RemoveSnippetResult, MutationError>> {
  return tracked(ctx, "remove_snippet", { snippetId: args.snippetId }, () =>
    withSnippetLock(ctx.folder, args.snippetId, () => removeSnippetImpl(ctx, args)),
  );
}
export function instantiateSnippet(
  ctx: MutationContext,
  args: InstantiateSnippetArgs,
): Promise<Result<InstantiateSnippetResult, MutationError>> {
  return tracked(
    ctx,
    "instantiate_snippet",
    (v) => ({ screenId: args.screenId, path: v.path, snippetId: args.snippetId }),
    () =>
      unlessArchived(ctx, { screenId: args.screenId }, () =>
        withScreenLock(ctx.folder, args.screenId, () => instantiateSnippetImpl(ctx, args)),
      ),
  );
}
export function updateSnippetArgs(
  ctx: MutationContext,
  args: UpdateSnippetArgsArgs,
): Promise<Result<UpdateSnippetArgsResult, MutationError>> {
  return tracked(ctx, "update_snippet_args", { screenId: args.screenId }, () =>
    unlessArchived(ctx, { screenId: args.screenId }, () =>
      withScreenLock(ctx.folder, args.screenId, () => updateSnippetArgsImpl(ctx, args)),
    ),
  );
}

export type {
  AddSnippetArgs,
  AddSnippetResult,
  InstantiateSnippetArgs,
  InstantiateSnippetResult,
  RemoveSnippetArgs,
  RemoveSnippetResult,
  UpdateSnippetArgs,
  UpdateSnippetArgsArgs,
  UpdateSnippetArgsResult,
  UpdateSnippetResult,
};
