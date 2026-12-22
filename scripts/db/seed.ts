/**
 * scripts/db/seed.ts
 *
 *   npm run db:seed              seed categories (upsert) + questions (insert missing)
 *   npm run db:seed -- --force   also activate categories that were disabled
 *
 * Idempotent: running it twice changes nothing. Categories are matched by slug,
 * questions by their normalised text, so a question you edited in the admin panel is
 * never overwritten.
 */
import { Client } from "pg";
import { loadEnv, resolveDatabaseUrl } from "./env";
import { SEED_CATEGORIES } from "../../supabase/seed/categories";
import { SEED_QUESTIONS } from "../../supabase/seed/questions";

async function main() {
  loadEnv();
  const force = process.argv.includes("--force");
  const databaseUrl = resolveDatabaseUrl();
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set. See .env.example.");
    process.exit(1);
  }
  const local = /(127\.0\.0\.1|localhost|\/\/postgres@)/.test(databaseUrl);
  const client = new Client({ connectionString: databaseUrl, ssl: local ? undefined : { rejectUnauthorized: false } });
  await client.connect();

  try {
    await client.query("begin");

    // ---- categories -------------------------------------------------------
    const idBySlug = new Map<string, string>();
    let categoriesInserted = 0;
    let categoriesUpdated = 0;

    for (const category of SEED_CATEGORIES) {
      const existing = await client.query<{ id: string }>(
        `select id from public.categories where slug = $1`,
        [category.slug],
      );
      if (existing.rows.length > 0) {
        const id = existing.rows[0]!.id;
        await client.query(
          `update public.categories
              set name_ar = $2, name_en = $3, description = $4, icon = $5, sort_order = $6,
                  is_active = case when $7 then true else is_active end
            where id = $1`,
          [id, category.nameAr, category.nameEn, category.description, category.icon, category.sortOrder, force],
        );
        idBySlug.set(category.slug, id);
        categoriesUpdated += 1;
      } else {
        const inserted = await client.query<{ id: string }>(
          `insert into public.categories (slug, name_ar, name_en, description, icon, sort_order, is_active)
           values ($1, $2, $3, $4, $5, $6, true) returning id`,
          [category.slug, category.nameAr, category.nameEn, category.description, category.icon, category.sortOrder],
        );
        idBySlug.set(category.slug, inserted.rows[0]!.id);
        categoriesInserted += 1;
      }
    }

    // ---- subcategories ----------------------------------------------------
    let subcategoriesUpserted = 0;
    for (const category of SEED_CATEGORIES) {
      const parentId = idBySlug.get(category.slug)!;
      for (const child of category.children ?? []) {
        const existing = await client.query<{ id: string }>(
          `select id from public.categories where slug = $1`,
          [child.slug],
        );
        if (existing.rows.length > 0) {
          await client.query(
            `update public.categories set name_ar = $2, name_en = $3, parent_category_id = $4 where id = $1`,
            [existing.rows[0]!.id, child.nameAr, child.nameEn, parentId],
          );
        } else {
          await client.query(
            `insert into public.categories (slug, name_ar, name_en, icon, parent_category_id, sort_order, is_active)
             values ($1, $2, $3, $4, $5, 0, true)`,
            [child.slug, child.nameAr, child.nameEn, child.icon ?? null, parentId],
          );
        }
        subcategoriesUpserted += 1;
      }
    }

    // ---- questions --------------------------------------------------------
    let inserted = 0;
    let skipped = 0;
    let aliasesInserted = 0;
    const warnings: string[] = [];

    for (const question of SEED_QUESTIONS) {
      const categoryId = idBySlug.get(question.category);
      if (!categoryId) {
        warnings.push(`unknown category "${question.category}" for: ${question.question}`);
        continue;
      }
      let subcategoryId: string | null = null;
      if (question.subcategory) {
        const sub = await client.query<{ id: string }>(
          `select id from public.categories where slug = $1 and parent_category_id = $2`,
          [question.subcategory, categoryId],
        );
        if (sub.rows.length > 0) subcategoryId = sub.rows[0]!.id;
        else warnings.push(`unknown subcategory "${question.subcategory}" for: ${question.question}`);
      }

      const duplicate = await client.query<{ id: string }>(
        `select id from public.questions where md5(lower(btrim(question_text_ar))) = md5(lower(btrim($1)))`,
        [question.question],
      );
      if (duplicate.rows.length > 0) {
        skipped += 1;
        continue;
      }

      const rows = await client.query<{ id: string }>(
        `insert into public.questions
           (category_id, subcategory_id, question_text_ar, correct_answer, explanation, difficulty, is_active)
         values ($1, $2, $3, $4, $5, $6, true)
         returning id`,
        [
          categoryId,
          subcategoryId,
          question.question,
          question.answer,
          question.explanation ?? null,
          question.difficulty,
        ],
      );
      const questionId = rows.rows[0]!.id;
      inserted += 1;

      const aliases = [question.answer, ...(question.aliases ?? [])];
      for (const alias of aliases) {
        const res = await client.query(
          `insert into public.accepted_answers (question_id, accepted_answer, language, answer_type)
           values ($1, $2, $3, $4)
           on conflict (question_id, normalized) do nothing`,
          [questionId, alias, /[a-z]/i.test(alias) ? "en" : "ar", alias === question.answer ? "canonical" : "alias"],
        );
        if (res.rowCount) aliasesInserted += 1;
      }
    }

    await client.query("commit");

    console.log("Seed complete.");
    console.log(`  categories : ${categoriesInserted} inserted, ${categoriesUpdated} updated, ${subcategoriesUpserted} subcategories`);
    console.log(`  questions  : ${inserted} inserted, ${skipped} already present (skipped)`);
    console.log(`  aliases    : ${aliasesInserted} inserted`);
    if (warnings.length) {
      console.log(`  warnings   : ${warnings.length}`);
      for (const w of warnings) console.log(`    - ${w}`);
    }
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
