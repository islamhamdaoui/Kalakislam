"use client";

import type { AdminCategoryNode } from "@/lib/client/adminApi";

/** Flattens the category tree into a single list (parents first, then children). */
export function flattenCategories(nodes: AdminCategoryNode[]): AdminCategoryNode[] {
  const out: AdminCategoryNode[] = [];
  const walk = (list: AdminCategoryNode[]) => {
    for (const node of list) {
      out.push(node);
      walk(node.children ?? []);
    }
  };
  walk(nodes);
  return out;
}

/** Main categories only (used when picking the parent of a new subcategory). */
export function rootCategories(nodes: AdminCategoryNode[]): AdminCategoryNode[] {
  return nodes.filter((node) => !node.parent_category_id);
}
