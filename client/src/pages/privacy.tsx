import { usePublicPageMeta } from "@/hooks/usePageMeta";
import { TERMS_EFFECTIVE_DATE } from "@/legal/terms";

export default function PrivacyPage() {
  usePublicPageMeta("/privacy");
  return (
    <div className="bg-slate-50">
      <div className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 lg:px-8 lg:py-12">
        <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 lg:p-10">
          <header className="mb-8 space-y-2">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">Privacy Policy</h1>
            <p className="text-sm text-slate-600">Effective Date: {TERMS_EFFECTIVE_DATE}</p>
            <p className="text-slate-700">
              RealEnhance (operated by PulseWorks Limited) respects your privacy and is committed to protecting your
              personal information.
            </p>
          </header>

          <div className="space-y-8 text-slate-700">
            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">Information We Collect</h2>
              <p>When you use RealEnhance, we may collect:</p>
              <ul className="list-disc space-y-2 pl-6">
                <li>account information (name, email and, if you sign in with Google, your Google account ID)</li>
                <li>a record of your acceptance of our Terms of Service (the version and the date and time)</li>
                <li>uploaded images</li>
                <li>usage data related to image processing</li>
                <li>billing and subscription information</li>
              </ul>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">How We Use Information</h2>
              <p>We use collected information to:</p>
              <ul className="list-disc space-y-2 pl-6">
                <li>provide the RealEnhance service</li>
                <li>process uploaded images</li>
                <li>manage accounts and subscriptions</li>
                <li>keep a record of the Terms you have agreed to</li>
                <li>improve system performance</li>
                <li>communicate service updates</li>
              </ul>
              <p>Uploaded images are processed only for the purpose of delivering the Service to you.</p>
              <p>
                We do not use your images in our marketing unless you have separately and voluntarily given us
                permission for specific images, as described below.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">Optional Marketing Permission</h2>
              <p>
                You can choose to let us feature selected images in RealEnhance marketing, such as our website and
                gallery, before-and-after examples, advertising, social media, and sales demonstrations. This is
                optional and is not needed to use RealEnhance. Section 6 of our Terms of Service explains it in full.
              </p>
              <p>
                If you give permission for an image, we may use the original and processed versions of that image for
                those purposes. Unless you separately agree, we will not publish the property address, your name,
                your agency's name, or other identifying or confidential details.
              </p>
              <p>
                We keep a record of which images you gave permission for, when, and any withdrawal. You can withdraw
                permission at any time by emailing hello@pulseworks.co.nz, and we will stop using the image in new
                marketing.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">Data Storage</h2>
              <p>
                Images and related data are stored so that we can process them, you can download them, and you can view
                your image history in your account. Older images may be removed over time, for example when your
                account's image history reaches its storage limit.
              </p>
              <p>RealEnhance takes reasonable measures to protect stored data from unauthorized access.</p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">Third-Party Services</h2>
              <p>
                To provide the Service, RealEnhance uses trusted third-party providers for hosting, image processing,
                data storage and payments. Some of these providers are located outside New Zealand.
              </p>
              <p>
                When we share information with them, we take reasonable steps to make sure it is protected to a
                standard comparable to the New Zealand Privacy Act 2020. These providers may process data only as
                necessary to provide their services.
              </p>
              <p>We do not sell your images or personal information.</p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">User Rights</h2>
              <p>
                Users may request deletion of their account and associated personal data by contacting RealEnhance.
              </p>
            </section>

            <section className="space-y-3">
              <h2 className="text-xl font-semibold text-slate-900">Changes to this Policy</h2>
              <p>This Privacy Policy may be updated periodically.</p>
              <p>
                Continued use of the Service constitutes acceptance of the updated policy. An update to this policy
                never by itself gives us permission to use your images in marketing.
              </p>
            </section>
          </div>
        </article>
      </div>
    </div>
  );
}
