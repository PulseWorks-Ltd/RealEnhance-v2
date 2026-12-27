/**
 * Layout for the comparison articles (/realenhance-vs-boxbrownie,
 * /best-virtual-staging-nz, /roomgpt-alternative). Each article's text is
 * kept as written in a small markdown-style string and rendered here, so the
 * wording on the page is exactly the approved copy.
 *
 * Supported: "## " and "### " headings, "- " lists, "| a | b |" tables,
 * **bold**, *italic*, [link text](/path) and plain paragraphs (blank-line
 * separated). Plain presentational code: renders the same at build time and
 * in the browser.
 */
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Breadcrumb, FaqList, type FaqEntry } from "@/components/marketing/ServicePageParts";

const linkClass = "font-medium text-emerald-700 underline-offset-2 hover:text-emerald-800 hover:underline";

/** **bold**, *italic* and [text](href) inside one line of text. */
export function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|\*(.+?)\*|\[(.+?)\]\((.+?)\)/g;
  let last = 0;
  let k = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<strong key={k++} className="font-semibold text-slate-900">{renderInline(m[1])}</strong>);
    else if (m[2] !== undefined) out.push(<em key={k++}>{renderInline(m[2])}</em>);
    else {
      const href = m[4];
      const label = renderInline(m[3]);
      out.push(
        href.startsWith("/") ? (
          <Link key={k++} to={href} className={linkClass}>{label}</Link>
        ) : (
          <a key={k++} href={href} className={linkClass}>{label}</a>
        ),
      );
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

/** Wide tables scroll sideways on small screens instead of squashing. */
function ArticleTable({ rows }: { rows: string[] }) {
  const [head, , ...body] = rows;
  return (
    <div className="my-6 -mx-4 sm:mx-0 overflow-x-auto">
      <table className="w-full min-w-[36rem] border-collapse text-left text-sm sm:rounded-xl">
        <thead>
          <tr className="border-b-2 border-slate-200 bg-slate-50">
            {cells(head).map((c, i) => (
              <th key={i} scope="col" className="px-4 py-3 font-semibold text-slate-900 align-bottom">{renderInline(c)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, ri) => (
            <tr key={ri} className="border-b border-slate-200">
              {cells(r).map((c, ci) =>
                ci === 0 ? (
                  <th key={ci} scope="row" className="px-4 py-3 font-semibold text-slate-900 align-top">{renderInline(c)}</th>
                ) : (
                  <td key={ci} className="px-4 py-3 text-slate-700 align-top">{renderInline(c)}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Renders the article body (everything after the intro). */
export function ArticleBody({ source }: { source: string }) {
  const blocks = source.trim().split(/\n\s*\n/);
  return (
    <>
      {blocks.map((block, i) => {
        const lines = block.split("\n").map((l) => l.trimEnd());
        const first = lines[0];
        if (first.startsWith("### ")) {
          return (
            <div key={i}>
              <h3 className="mt-8 text-xl font-semibold text-slate-900">{renderInline(first.slice(4))}</h3>
              {lines.length > 1 && <ArticleBody source={lines.slice(1).join("\n")} />}
            </div>
          );
        }
        if (first.startsWith("## ")) {
          return (
            <div key={i}>
              <h2 className="mt-12 text-2xl lg:text-3xl font-serif font-semibold text-slate-900">{renderInline(first.slice(3))}</h2>
              {lines.length > 1 && <ArticleBody source={lines.slice(1).join("\n")} />}
            </div>
          );
        }
        if (first.startsWith("|")) return <ArticleTable key={i} rows={lines} />;
        if (first.startsWith("- ")) {
          return (
            <ul key={i} className="mt-4 list-disc space-y-2 pl-6 text-slate-700 leading-relaxed marker:text-emerald-600">
              {lines.map((l, li) => <li key={li}>{renderInline(l.replace(/^- /, ""))}</li>)}
            </ul>
          );
        }
        return <p key={i} className="mt-4 text-slate-700 leading-relaxed">{renderInline(lines.join(" "))}</p>;
      })}
    </>
  );
}

/** schema.org Question/Answer text: the answer without markdown marks. */
export const plainText = (s: string) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\*(.+?)\*/g, "$1").replace(/\[(.+?)\]\((.+?)\)/g, "$1");

export interface ArticleFaq {
  q: string;
  a: string;
}

export function ArticleLayout({
  breadcrumb,
  title,
  intro,
  body,
  faq,
  structuredData,
}: {
  breadcrumb: string;
  title: string;
  intro: string;
  body: string;
  faq?: readonly ArticleFaq[];
  structuredData: string;
}) {
  const faqItems: FaqEntry[] = (faq ?? []).map((f) => ({ q: f.q, a: renderInline(f.a) }));
  return (
    <div className="min-h-screen bg-white font-sans text-slate-600">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      <article>
        <header className="bg-white pt-8 pb-8 lg:pt-10">
          <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
            <Breadcrumb current={breadcrumb} />
            <h1 className="mt-6 text-[2rem] sm:text-5xl font-serif font-bold text-slate-900 leading-tight">{title}</h1>
            <p className="mt-6 text-lg text-slate-600 leading-relaxed">{renderInline(intro)}</p>
          </div>
        </header>
        <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 pb-16">
          <ArticleBody source={body} />
        </div>
        {faqItems.length > 0 && (
          <section className="bg-slate-50 py-16 lg:py-20">
            <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
              <h2 className="mb-10 text-center text-2xl lg:text-3xl font-serif font-semibold text-slate-900">Common questions</h2>
              <FaqList items={faqItems} />
            </div>
          </section>
        )}
      </article>
    </div>
  );
}
