"use client";

/**
 * AdminCategories — view the category tree with question counts, add categories /
 * subcategories, edit names/icon/description, enable-disable, and delete empty ones.
 */
import { useCallback, useEffect, useState } from "react";
import { AdminApiError, adminApi, type AdminCategoryNode } from "@/lib/client/adminApi";
import { flattenCategories, rootCategories } from "@/components/admin/categoryUtils";

interface AdminCategoriesProps {
  onChanged: () => void;
}

interface CategoryForm {
  id?: string;
  slug: string;
  nameAr: string;
  nameEn: string;
  description: string;
  icon: string;
  parentCategoryId: string;
  isActive: boolean;
  sortOrder: number;
}

const EMPTY_FORM: CategoryForm = {
  slug: "",
  nameAr: "",
  nameEn: "",
  description: "",
  icon: "🎯",
  parentCategoryId: "",
  isActive: true,
  sortOrder: 0,
};

export function AdminCategories({ onChanged }: AdminCategoriesProps) {
  const [nodes, setNodes] = useState<AdminCategoryNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<CategoryForm | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await adminApi.categories();
      setNodes(result.categories);
    } catch (caught) {
      setError(caught instanceof AdminApiError ? caught.message : "فشل تحميل التصنيفات.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const flat = flattenCategories(nodes);
  const roots = rootCategories(nodes);

  async function toggleActive(node: AdminCategoryNode) {
    try {
      await adminApi.updateCategory(node.id, { isActive: !node.is_active });
      setNotice(
        node.is_active
          ? "تم تعطيل التصنيف وأسئلته."
          : "تم تفعيل التصنيف. فعّل أسئلته إن لزم.",
      );
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof AdminApiError ? caught.message : "فشل التحديث.");
    }
  }

  async function remove(node: AdminCategoryNode) {
    if (!window.confirm(`حذف التصنيف «${node.name_ar}»؟`)) return;
    try {
      await adminApi.deleteCategory(node.id);
      setNotice("تم حذف التصنيف.");
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof AdminApiError ? caught.message : "فشل الحذف.");
    }
  }

  async function submit() {
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      const payload = {
        slug: form.slug.trim(),
        nameAr: form.nameAr.trim(),
        nameEn: form.nameEn.trim(),
        description: form.description.trim() || null,
        icon: form.icon.trim() || null,
        parentCategoryId: form.parentCategoryId || null,
        isActive: form.isActive,
        sortOrder: Number(form.sortOrder) || 0,
      };
      if (form.id) await adminApi.updateCategory(form.id, payload);
      else await adminApi.createCategory(payload);
      setForm(null);
      setNotice("تم حفظ التصنيف.");
      await load();
      onChanged();
    } catch (caught) {
      setError(caught instanceof AdminApiError ? caught.message : "فشل الحفظ.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section className="card flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 className="h3">التصنيفات</h2>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setForm({ ...EMPTY_FORM })}>
            + تصنيف جديد
          </button>
        </div>
        <p className="muted text-[0.8rem]">
          التصنيفات مخزّنة في قاعدة البيانات، وليست مكتوبة في الكود. أي تصنيف مفعّل يحتوي أسئلة يظهر
          تلقائياً في شاشة إنشاء الغرفة.
        </p>
      </section>

      {error && (
        <div className="rounded-2xl border border-[color:var(--color-coral-200)] bg-[color:var(--color-coral-50)] px-3.5 py-2.5 text-[0.85rem] font-semibold text-[color:var(--color-coral-700)]">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-2xl border border-[color:var(--color-leaf-200)] bg-[color:var(--color-leaf-50)] px-3.5 py-2.5 text-[0.85rem] font-semibold text-[color:var(--color-leaf-700)]">
          {notice}
        </div>
      )}

      {loading ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 5 }).map((_, index) => (
            <div key={index} className="skeleton h-16 w-full" />
          ))}
        </div>
      ) : (
        <section className="flex flex-col gap-2">
          {roots.map((node) => (
            <div key={node.id} className="flex flex-col gap-1.5">
              <CategoryRow
                node={node}
                onEdit={() =>
                  setForm({
                    id: node.id,
                    slug: node.slug,
                    nameAr: node.name_ar,
                    nameEn: node.name_en,
                    description: node.description ?? "",
                    icon: node.icon ?? "",
                    parentCategoryId: node.parent_category_id ?? "",
                    isActive: node.is_active,
                    sortOrder: node.sort_order,
                  })
                }
                onToggle={() => void toggleActive(node)}
                onDelete={() => void remove(node)}
                onAddChild={() =>
                  setForm({ ...EMPTY_FORM, parentCategoryId: node.id, sortOrder: node.children.length + 1 })
                }
              />
              {node.children.map((child) => (
                <CategoryRow
                  key={child.id}
                  node={child}
                  child
                  onEdit={() =>
                    setForm({
                      id: child.id,
                      slug: child.slug,
                      nameAr: child.name_ar,
                      nameEn: child.name_en,
                      description: child.description ?? "",
                      icon: child.icon ?? "",
                      parentCategoryId: child.parent_category_id ?? "",
                      isActive: child.is_active,
                      sortOrder: child.sort_order,
                    })
                  }
                  onToggle={() => void toggleActive(child)}
                  onDelete={() => void remove(child)}
                />
              ))}
            </div>
          ))}
          {roots.length === 0 && (
            <div className="card text-center">
              <p className="muted">لا توجد تصنيفات بعد. شغّل seed التصنيفات أو أضف تصنيفاً.</p>
            </div>
          )}
        </section>
      )}

      {form && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4">
          <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-[color:var(--color-paper-200)] bg-[#0c1020] p-4 sm:rounded-3xl">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="h3">{form.id ? "تعديل تصنيف" : "تصنيف جديد"}</h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm(null)}>
                إغلاق
              </button>
            </div>

            <div className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="label">الاسم العربي</label>
                  <input
                    className="field"
                    value={form.nameAr}
                    onChange={(event) => setForm({ ...form, nameAr: event.target.value })}
                  />
                </div>
                <div>
                  <label className="label">الاسم الإنكليزي</label>
                  <input
                    className="field"
                    value={form.nameEn}
                    onChange={(event) => setForm({ ...form, nameEn: event.target.value })}
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="label">المعرّف (slug)</label>
                  <input
                    className="field ltr-nums text-start"
                    value={form.slug}
                    placeholder="general-knowledge"
                    onChange={(event) => setForm({ ...form, slug: event.target.value })}
                  />
                </div>
                <div>
                  <label className="label">الأيقونة</label>
                  <input
                    className="field text-center"
                    value={form.icon}
                    maxLength={4}
                    onChange={(event) => setForm({ ...form, icon: event.target.value })}
                  />
                </div>
              </div>

              <div>
                <label className="label">الوصف (اختياري)</label>
                <input
                  className="field"
                  value={form.description}
                  onChange={(event) => setForm({ ...form, description: event.target.value })}
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="label">تصنيف أب (اختياري)</label>
                  <select
                    className="field !min-h-11 !py-2 text-[0.86rem]"
                    value={form.parentCategoryId}
                    onChange={(event) => setForm({ ...form, parentCategoryId: event.target.value })}
                  >
                    <option value="">تصنيف رئيسي</option>
                    {roots
                      .filter((root) => root.id !== form.id)
                      .map((root) => (
                        <option key={root.id} value={root.id}>
                          {root.name_ar}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="label">الترتيب</label>
                  <input
                    type="number"
                    className="field ltr-nums"
                    value={form.sortOrder}
                    onChange={(event) => setForm({ ...form, sortOrder: Number(event.target.value) || 0 })}
                  />
                </div>
              </div>

              <label className="flex items-center justify-between gap-3 rounded-2xl border border-[color:var(--color-paper-200)] bg-[color:var(--color-paper-50)] px-3.5 py-3">
                <span className="text-[0.86rem] font-bold">مفعّل</span>
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-[color:var(--color-blue-500)]"
                  checked={form.isActive}
                  onChange={(event) => setForm({ ...form, isActive: event.target.checked })}
                />
              </label>

              <button type="button" className="btn btn-primary btn-block" disabled={saving} onClick={() => void submit()}>
                {saving ? "جارٍ الحفظ…" : "حفظ التصنيف"}
              </button>
            </div>
          </div>
        </div>
      )}
      <span className="sr-only">{flat.length}</span>
    </>
  );
}

interface CategoryRowProps {
  node: AdminCategoryNode;
  child?: boolean;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
  onAddChild?: () => void;
}

function CategoryRow({ node, child = false, onEdit, onToggle, onDelete, onAddChild }: CategoryRowProps) {
  return (
    <article
      className={`card flex flex-col gap-2 !py-3 ${child ? "ms-5 !border-[color:var(--color-paper-200)]" : ""}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="text-xl leading-none" aria-hidden>
            {node.icon ?? "🎯"}
          </span>
          <div className="min-w-0">
            <h3 className="truncate text-[0.96rem] font-extrabold">{node.name_ar}</h3>
            <p className="ltr-nums truncate text-[0.72rem] font-semibold text-[color:var(--color-ink-500)]">
              {node.name_en} · {node.slug} · {node.question_count} سؤال
            </p>
          </div>
        </div>
        <span className={`chip shrink-0 text-[0.7rem] ${node.is_active ? "chip-leaf" : "chip-coral"}`}>
          {node.is_active ? "مفعّل" : "معطّل"}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onEdit}>
          تعديل
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onToggle}>
          {node.is_active ? "تعطيل" : "تفعيل"}
        </button>
        {onAddChild && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onAddChild}>
            + فرعي
          </button>
        )}
        {node.question_count === 0 && node.children.length === 0 && (
          <button type="button" className="btn btn-danger btn-sm" onClick={onDelete}>
            حذف
          </button>
        )}
      </div>
    </article>
  );
}
