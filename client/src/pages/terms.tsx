import { usePublicPageMeta } from "@/hooks/usePageMeta";
import { TERMS_EFFECTIVE_DATE, TERMS_VERSION } from "@/legal/terms";

export default function TermsPage() {
  usePublicPageMeta("/terms");
  return (
    <div className="bg-slate-50">
      <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 lg:px-8 lg:py-12">
        <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 lg:p-10">
          <header className="mb-8 space-y-2">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">RealEnhance Terms of Service</h1>
            <p className="text-sm text-slate-600">
              Effective Date: {TERMS_EFFECTIVE_DATE} · Version {TERMS_VERSION}
            </p>
            <p className="text-slate-700">
              Welcome to RealEnhance. These Terms of Service ("Terms") govern your use of the RealEnhance website,
              applications, and services (collectively, the "Service").
            </p>
            <p className="text-slate-700">
              When you create an account, we ask you to agree to these Terms, and we record which version you agreed
              to and when. By creating an account or using the Service, you agree to these Terms.
            </p>
            <p className="text-slate-700">If you do not agree to these Terms, you must not use the Service.</p>
          </header>

          <div className="space-y-8 text-slate-700">
            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">1. About RealEnhance</h2>
              <p>
                RealEnhance is operated by PulseWorks Limited ("RealEnhance", "we", "us"). It provides automated image
                enhancement, decluttering, and virtual staging tools designed primarily for property marketing.
              </p>
              <p>
                The Service processes images uploaded by users and generates enhanced or staged images using automated
                systems.
              </p>
              <p>
                RealEnhance provides tools only and does not verify the accuracy or authenticity of any images
                generated or uploaded.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">2. User Responsibility for Image Accuracy</h2>
              <p>
                Users are solely responsible for reviewing and verifying that any images generated, enhanced, or
                modified using the Service accurately represent the property before they are used in advertising,
                listings, or marketing.
              </p>
              <p>
                RealEnhance does not guarantee that generated images accurately represent the physical property and
                accepts no responsibility for any reliance placed on generated images.
              </p>
              <p>
                Users must ensure that their use of images complies with all applicable laws, regulations, and
                industry standards governing property marketing and advertising.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">3. Virtual Staging Disclosure</h2>
              <p>
                Where required by law, regulation, or professional guidelines, users must clearly disclose that images
                have been digitally enhanced or virtually staged.
              </p>
              <p>
                RealEnhance accepts no responsibility for how images are presented or disclosed once downloaded or
                published by users.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">4. Your Images</h2>
              <p>You keep ownership of the images you upload to the Service.</p>
              <p>By uploading images, you confirm that:</p>
              <ul className="list-disc space-y-2 pl-6">
                <li>
                  you own the images, or have all the permissions needed (for example, from the photographer) to
                  upload them and have them processed by the Service
                </li>
                <li>the images do not infringe any copyright, privacy, or other rights</li>
                <li>the images do not contain unlawful content</li>
              </ul>
              <p>
                You give RealEnhance a limited, non-exclusive licence to process, store, and deliver your images solely
                for the purpose of providing the Service to you. This includes passing them to the providers we use to
                host and process them (see our Privacy Policy).
              </p>
              <p>
                This licence does not allow RealEnhance to use your images in its own marketing. We will only do that
                if you give us separate permission for specific images under Section 6.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">5. Processed Images</h2>
              <p>
                "Processed images" are the enhanced, decluttered, or staged versions of your images that the Service
                produces.
              </p>
              <p>
                RealEnhance does not claim ownership of processed images made from your uploads. Subject to these Terms
                and to the rights of anyone else in the original image (such as the photographer), you may use your
                processed images for your own property marketing and other lawful purposes.
              </p>
              <p>
                A processed image still contains your original image, so any rights in the original continue to apply
                to it, and your use must follow Sections 2 and 3.
              </p>
              <p>
                RealEnhance uses processed images in the same limited way as your uploads: solely to provide the Service
                to you, unless you give permission under Section 6.
              </p>
              <p>
                RealEnhance keeps all rights in the Service itself, including its software and website. These Terms do
                not give you any rights in the Service beyond using it as described here.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">6. Optional Marketing Permission</h2>
              <p>
                You may choose to let RealEnhance feature selected images in its marketing. This is entirely optional.
                You do not need to give it to use the Service, and saying no does not affect your account.
              </p>
              <p>
                Permission applies only to the specific images you choose and tell us about in writing (for example,
                by email). Uploading images, using the Service, or agreeing to these Terms does not give this
                permission.
              </p>
              <p>
                Only give permission for an image if you own its copyright, or have the authority of the copyright
                owner (such as the photographer) and anyone else whose permission is needed.
              </p>
              <p>
                For each image you give permission for, you allow RealEnhance, without payment, to copy, adapt (for
                example, crop, resize, or remove identifying details), publish, and display the original and processed
                versions of that image in:
              </p>
              <ul className="list-disc space-y-2 pl-6">
                <li>the RealEnhance website and image gallery</li>
                <li>before-and-after examples</li>
                <li>landing pages and advertising</li>
                <li>social media</li>
                <li>sales presentations and demonstrations</li>
                <li>other RealEnhance promotional material</li>
              </ul>
              <p>
                Unless you separately agree, we will not publish the property address, your name, your agency's name,
                or other identifying or confidential details, and we may remove or obscure such details before use.
              </p>
              <p>
                You can withdraw permission for an image at any time by emailing{" "}
                <a href="mailto:hello@pulseworks.co.nz" className="font-semibold text-emerald-700 underline">
                  hello@pulseworks.co.nz
                </a>
                . After that, we will not use the image in any new marketing, and we will remove it from our website
                and the social media accounts we control within a reasonable time, where reasonably practicable.
                Material that has already been printed or distributed, or copies kept by others, may not be possible
                to recall.
              </p>
              <p>We keep a record of the permissions given and withdrawn.</p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">7. System-Generated Output</h2>
              <p>
                Images produced by the Service are created automatically by RealEnhance's image enhancement and
                staging software, without manual editing by a person.
              </p>
              <p>
                Because the process is automated, outputs may occasionally contain inaccuracies, visual artefacts, or
                changes that do not reflect the actual property.
              </p>
              <p>Users must review every output before use (see Section 2).</p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">8. Acceptable Use</h2>
              <p>Users agree not to use the Service:</p>
              <ul className="list-disc space-y-2 pl-6">
                <li>to create misleading or deceptive marketing materials</li>
                <li>to alter images in a way that misrepresents property structure or features</li>
                <li>to violate any real estate advertising regulations</li>
                <li>to upload unlawful, harmful, or infringing content</li>
                <li>to attempt to disrupt or reverse engineer the Service</li>
              </ul>
              <p>RealEnhance may suspend or terminate accounts that violate these rules.</p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">9. Subscriptions and Billing</h2>
              <p>Some features of the Service require a paid subscription.</p>
              <p>Subscription plans may include monthly credit allowances and billing cycles.</p>
              <p>By subscribing, you agree to pay the applicable fees associated with your chosen plan.</p>
              <p>Unless cancelled before renewal, subscriptions automatically renew each billing period.</p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">10. Service Availability</h2>
              <p>RealEnhance strives to maintain reliable service but does not guarantee uninterrupted availability.</p>
              <p>
                The Service may be modified, updated, or temporarily unavailable due to maintenance or technical
                issues.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">11. Limitation of Liability</h2>
              <p>
                To the maximum extent permitted by law, RealEnhance shall not be liable for any indirect, incidental,
                consequential, or special damages arising from the use of the Service.
              </p>
              <p>This includes, but is not limited to:</p>
              <ul className="list-disc space-y-2 pl-6">
                <li>loss of business</li>
                <li>loss of revenue</li>
                <li>loss of data</li>
                <li>reliance on generated images</li>
              </ul>
              <p>
                The total liability of RealEnhance for any claim shall not exceed the amount paid by the user for the
                Service during the preceding 12 months.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">12. Indemnity</h2>
              <p>
                Users agree to indemnify and hold harmless RealEnhance and its operators from any claims, damages,
                liabilities, or expenses arising from:
              </p>
              <ul className="list-disc space-y-2 pl-6">
                <li>the user’s use of generated images</li>
                <li>property marketing materials created using the Service</li>
                <li>violation of these Terms or applicable laws.</li>
              </ul>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">13. Termination</h2>
              <p>RealEnhance may suspend or terminate accounts that violate these Terms or misuse the Service.</p>
              <p>Users may cancel their account at any time.</p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">14. Changes to Terms</h2>
              <p>
                RealEnhance may update these Terms from time to time. The effective date and version are shown at the
                top of this page, and we will let you know about significant changes (for example, by email or in the
                app).
              </p>
              <p>
                Continued use of the Service after an update takes effect means the updated Terms apply to your
                continued use. Updates are not retrospective. In particular, no update to these Terms gives RealEnhance
                permission to use your images in marketing; that always requires your separate permission under
                Section 6.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">15. Governing Law</h2>
              <p>These Terms are governed by the laws of New Zealand.</p>
              <p>
                Any disputes arising from these Terms will be subject to the jurisdiction of the courts of New Zealand.
              </p>
            </section>
          </div>
        </article>
      </div>
    </div>
  );
}
