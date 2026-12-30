import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { apiUrl } from '../lib/api';
import Logo from '../components/Logo';
import Icon, { IconName } from '../components/Icons';
import RevenueTrendChart from '../components/charts/RevenueTrendChart';
import TopItemsChart from '../components/charts/TopItemsChart';
import SalesHeatmap from '../components/charts/SalesHeatmap';
import HospitalityCarousel from '../components/HospitalityCarousel';
import dashboardScreenshot from '../../../docs/screenshots/dashboard.png';

const CONTACT_EMAIL = 'dylanteopaco@gmail.com';
const WALKTHROUGH_HREF = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('RestaurantIQ walkthrough')}`;

const SAMPLE_TREND = [
  8200, 7600, 9100, 8800, 10200, 9600, 11400, 10800, 12100, 11600, 12800, 12300,
].map((dollars, i) => ({
  date: `2026-05-${String(i * 2 + 1).padStart(2, '0')}`,
  revenue_cents: dollars * 100,
}));

const SAMPLE_TOP = [
  { name: 'Wood-Fired Margherita', revenue_cents: 1184000, orders: 740 },
  { name: 'Short Rib Pappardelle', revenue_cents: 912800, orders: 326 },
  { name: 'Burrata & Heirloom', revenue_cents: 762000, orders: 508 },
  { name: 'Crispy Calamari', revenue_cents: 634200, orders: 453 },
  { name: 'Tuscan Kale Caesar', revenue_cents: 516100, orders: 397 },
  { name: 'Truffle Fries', revenue_cents: 387000, orders: 430 },
];

const SAMPLE_HEAT = (() => {
  const out: { day: number; hour: number; revenue_cents: number; orders: number }[] = [];
  for (let day = 0; day < 7; day++) {
    for (let hour = 11; hour <= 22; hour++) {
      const peak = hour >= 18 && hour <= 20;
      const weekend = day === 5 || day === 6;
      let orders = (hour - 9) * 2;
      if (peak) orders *= 3;
      if (weekend) orders = Math.round(orders * 1.4);
      out.push({ day, hour, orders, revenue_cents: orders * 1600 });
    }
  }
  return out;
})();

const Wordmark = ({ footer = false }: { footer?: boolean }) => (
  <span className="text-lg font-bold tracking-normal">
    Restaurant<span className={footer ? 'text-[#9db8d6]' : 'text-navy-700'}>IQ</span>
  </span>
);

const TopNav = () => (
  <nav className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-line">
    <div className="max-w-[1200px] mx-auto px-5 sm:px-8 lg:px-10 flex items-center h-[68px] gap-4">
      <Link to="/" className="flex items-center gap-3 text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-navy-500 rounded-md">
        <Logo size={24} on="light" />
        <Wordmark />
      </Link>
      <div className="hidden md:flex items-center gap-1 ml-5">
        {[
          ['Product', '#product'],
          ['Decisions', '#decisions'],
          ['Analytics', '#analytics'],
        ].map(([label, href]) => (
          <a key={href} href={href} className="px-3 py-2 rounded-md text-sm font-semibold text-ink-2 hover:text-ink hover:bg-canvas transition-colors">
            {label}
          </a>
        ))}
      </div>
      <div className="ml-auto flex items-center gap-2">
        <Link to="/demo" className="hidden sm:block px-3 text-sm font-semibold text-ink-2 hover:text-ink whitespace-nowrap">
          View demo
        </Link>
        <Link to="/login" className="px-3 text-sm font-semibold text-ink-2 hover:text-ink whitespace-nowrap">
          Sign in
        </Link>
        <Link to="/signup" className="inline-flex items-center h-10 px-4 rounded-md bg-navy-700 text-white text-sm font-bold hover:bg-navy-800 transition-colors whitespace-nowrap">
          Join pilot
        </Link>
      </div>
    </div>
  </nav>
);

const Eyebrow = ({ children, navy = false, center = false }: { children: React.ReactNode; navy?: boolean; center?: boolean }) => (
  <span className={`inline-flex items-center gap-2 text-xs font-bold tracking-[0.08em] uppercase whitespace-nowrap ${navy ? 'text-[#9db8d6]' : 'text-navy-600'} ${center ? 'justify-center' : ''}`}>
    {children}
  </span>
);

const ScreenshotPanel = () => (
  <figure className="border border-line bg-surface rounded-lg shadow-shot overflow-hidden">
    <img
      src={dashboardScreenshot}
      alt="RestaurantIQ dashboard showing menu performance, alert summary, revenue, orders, average order value, and item table"
      className="block w-full h-auto"
    />
    <figcaption className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-t border-line bg-canvas px-4 py-3 text-[13px] text-ink-3">
      <span>The dashboard, shown with sample data.</span>
    </figcaption>
  </figure>
);

const Hero = () => (
  <section className="pt-12 sm:pt-16 pb-12 sm:pb-16 bg-surface">
    <div className="max-w-[1200px] mx-auto px-5 sm:px-8 lg:px-10">
      <div className="grid grid-cols-1 lg:grid-cols-[0.82fr_1.18fr] gap-12 lg:gap-12 items-center">
        <div>
          <div className="mb-6"><Eyebrow>RestaurantIQ pilot</Eyebrow></div>
          <h1 className="text-[38px] sm:text-[52px] font-extrabold tracking-normal leading-[1.06] text-ink max-w-[12ch]">
            Menu decisions from actual sales.
          </h1>
          <p className="text-[18px] leading-[1.58] text-ink-2 max-w-[35ch] mt-6">
            RestaurantIQ connects to Square, then shows which dishes are driving
            revenue, dragging margin, or slipping before the next rush.
          </p>
          <div className="flex flex-col sm:flex-row sm:items-center gap-3 mt-8">
            <Link to="/signup" className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-md bg-navy-700 text-white text-[15px] font-bold hover:bg-navy-800 transition-colors">
              Join the pilot
              <Icon name="arrowUp" size={16} className="rotate-90" />
            </Link>
            <Link to="/demo" className="inline-flex items-center justify-center h-12 px-6 rounded-md border border-line text-ink font-bold text-[15px] hover:bg-canvas hover:border-ink-3 transition-colors">
              View demo
            </Link>
          </div>
          <p className="mt-3 text-sm text-ink-3">The demo uses sample data. No account needed.</p>
          <dl className="grid grid-cols-3 gap-4 mt-8 max-w-[440px]">
            {[
              ['30 days', 'default view'],
              ['Square', 'DoorDash planned'],
              ['Costs', 'margin-ready'],
            ].map(([value, label]) => (
              <div key={label} className="border-t border-line pt-3">
                <dt className="text-lg font-bold text-ink tnum">{value}</dt>
                <dd className="text-[13px] font-semibold text-ink-3">{label}</dd>
              </div>
            ))}
          </dl>
        </div>
        <HospitalityCarousel />
      </div>
    </div>
  </section>
);

const PilotBar = () => (
  <section className="border-y border-line bg-canvas">
    <div className="max-w-[1200px] mx-auto px-5 sm:px-8 lg:px-10 py-6 grid grid-cols-1 md:grid-cols-[auto_1fr_auto] gap-3 md:gap-5 items-center">
      <span className="inline-flex items-center gap-2 text-xs font-bold tracking-[0.08em] uppercase text-navy-600">
        <Icon name="store" size={16} /> Pilot restaurants wanted
      </span>
      <p className="text-[15px] leading-[1.55] text-ink-2">
        Built for independent operators who need weekly decisions, not another
        dashboard to babysit.
      </p>
      <a href={WALKTHROUGH_HREF} className="text-sm font-bold text-navy-700 hover:text-navy-800 underline underline-offset-4">
        Talk to the team
      </a>
    </div>
  </section>
);

const SectionHead = ({ eyebrow, title, body, center = false, navy = false }: { eyebrow: string; title: string; body: string; center?: boolean; navy?: boolean }) => (
  <div className={`max-w-[760px] ${center ? 'mx-auto text-center' : ''}`}>
    <div className="mb-4"><Eyebrow navy={navy} center={center}>{eyebrow}</Eyebrow></div>
    <h2 className={`text-[30px] sm:text-[40px] font-extrabold tracking-normal leading-[1.08] mb-4 ${navy ? 'text-white' : 'text-ink'}`}>{title}</h2>
    <p className={`text-[17px] leading-[1.58] font-medium ${navy ? 'text-white/75' : 'text-ink-2'}`}>{body}</p>
  </div>
);

const DecisionRow = ({ icon, title, body, signal }: { icon: IconName; title: string; body: string; signal: string }) => (
  <div className="grid grid-cols-[24px_1fr] gap-4 items-start border-t border-line py-6">
    <Icon name={icon} size={24} className="mt-0.5 text-navy-700" />
    <div>
      <h3 className="text-lg font-bold text-ink">{title}</h3>
      <p className="text-[15px] leading-[1.55] text-ink-2 mt-1">{body}</p>
      <p className="text-sm font-semibold text-ink mt-3">{signal}</p>
    </div>
  </div>
);

const ProductSection = () => (
  <section id="product" className="py-16 sm:py-20">
    <div className="max-w-[1200px] mx-auto px-5 sm:px-8 lg:px-10 grid grid-cols-1 lg:grid-cols-[0.95fr_1.05fr] gap-12 lg:gap-14">
      <SectionHead
        eyebrow="Built around operator questions"
        title="Less dashboard theater. More useful next moves."
        body="The first screen starts with what changed, then backs it up with the numbers an owner can act on: revenue, orders, item count, and menu-level trend."
      />
      <div>
        <DecisionRow
          icon="alerts"
          title="Catch the dish that is slipping"
          body="Flag a top item before the revenue drop becomes the whole week."
          signal="Example: Wagyu Burger down 31% this week"
        />
        <DecisionRow
          icon="margins"
          title="Separate sales from profit"
          body="Pair revenue with item cost so best-sellers do not hide thin margins."
          signal="Example: $29.00 price, $30.10 cost"
        />
        <DecisionRow
          icon="marketing"
          title="Turn the finding into a promo"
          body="Use the performance signal as the brief for a caption or special."
          signal="Then promote, reprice, or cut"
        />
      </div>
    </div>
  </section>
);

const WorkflowSection = () => {
  const steps: { t: string; d: string }[] = [
    { t: 'Connect Square', d: 'Your Square menu and orders land in one view, with setup help during the pilot. DoorDash is planned.' },
    { t: 'Review the week', d: 'Scan top movers, weak margins, time-of-day heat, and recent alerts without exporting a spreadsheet.' },
    { t: 'Make one clean move', d: 'Pick the dish to feature, fix, reprice, or stop pushing before the next service window.' },
  ];

  return (
    <section id="decisions" className="py-16 sm:py-20 bg-canvas">
      <div className="max-w-[1200px] mx-auto px-5 sm:px-8 lg:px-10">
        <SectionHead eyebrow="Workflow" title="A weekly rhythm for menu decisions." body="RestaurantIQ is intentionally narrow: connect Square, read the signals, make the menu move." />
        <ol className="grid grid-cols-1 md:grid-cols-3 gap-8 mt-12">
          {steps.map((s, i) => (
            <li key={s.t} className="border-t-2 border-navy-700 pt-6">
              <h3 className="text-lg font-bold text-ink">{i + 1}. {s.t}</h3>
              <p className="text-[15px] leading-[1.55] text-ink-2 mt-2">{s.d}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
};

const AnalyticsShowcase = () => (
  <section id="analytics" className="py-16 sm:py-20">
    <div className="max-w-[1200px] mx-auto px-5 sm:px-8 lg:px-10">
      <SectionHead eyebrow="Analytics" title="Concrete numbers before generated advice." body="The charts stay grounded in order and item data. AI-written guidance only sits on top of the measured facts." />
      <div className="grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-4 mt-12">
        <div className="bg-surface border border-line rounded-lg p-6">
          <div className="flex items-baseline justify-between gap-3 mb-4">
            <h3 className="text-lg font-bold text-ink">Revenue Trend</h3>
            <span className="text-[13px] text-ink-3 whitespace-nowrap">Sample data</span>
          </div>
          <RevenueTrendChart data={SAMPLE_TREND} loading={false} />
        </div>
        <div className="bg-surface border border-line rounded-lg p-6">
          <div className="flex items-baseline justify-between gap-3 mb-4">
            <h3 className="text-lg font-bold text-ink">Top Items by Revenue</h3>
            <span className="text-[13px] text-ink-3 whitespace-nowrap">Sample data</span>
          </div>
          <TopItemsChart data={SAMPLE_TOP} loading={false} />
        </div>
        <div className="bg-surface border border-line rounded-lg p-6 lg:col-span-2">
          <div className="flex items-baseline justify-between gap-3 mb-4">
            <h3 className="text-lg font-bold text-ink">Busiest Hours</h3>
            <span className="text-[13px] text-ink-3 whitespace-nowrap">Sample data</span>
          </div>
          <SalesHeatmap data={SAMPLE_HEAT} loading={false} />
        </div>
      </div>
      <div className="mt-12">
        <ScreenshotPanel />
      </div>
    </div>
  </section>
);

const FinalCTA = () => (
  <section className="py-16 sm:py-20 bg-navy-700 text-white text-center">
    <div className="max-w-[1200px] mx-auto px-5 sm:px-8 lg:px-10">
      <Eyebrow navy center>Start with one restaurant</Eyebrow>
      <h2 className="mt-4 text-[34px] sm:text-[46px] font-extrabold tracking-normal leading-[1.08] max-w-[20ch] mx-auto mb-6">
        Bring your menu data into one usable view.
      </h2>
      <p className="text-[18px] font-medium text-white/75 max-w-[48ch] mx-auto mb-8">
        Pilot restaurants get hands-on setup help and a direct line to the product team.
      </p>
      <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
        <Link to="/signup" className="inline-flex items-center justify-center gap-2 h-12 px-6 rounded-md bg-white text-navy-700 text-[15px] font-bold hover:bg-navy-50 transition-colors">
          Join pilot
          <Icon name="arrowUp" size={16} className="rotate-90" />
        </Link>
        <a href={WALKTHROUGH_HREF} className="inline-flex items-center justify-center h-12 px-6 rounded-md border border-white/25 bg-white/10 text-white text-[15px] font-bold hover:bg-white/15 transition-colors">
          Request walkthrough
        </a>
      </div>
    </div>
  </section>
);

const Footer = () => (
  <footer className="bg-navy-900 text-white/65 pt-12 pb-8">
    <div className="max-w-[1200px] mx-auto px-5 sm:px-8 lg:px-10 grid grid-cols-1 md:grid-cols-[1.6fr_1fr_1fr] gap-8">
      <div className="max-w-[32ch]">
        <div className="flex items-center gap-3 text-white mb-4">
          <Logo size={24} on="dark" /> <Wordmark footer />
        </div>
        <p className="text-[15px] leading-[1.6]">
          Restaurant analytics for weekly menu decisions: what sells, what slips,
          and what deserves attention before the next rush.
        </p>
      </div>
      <div>
        <h4 className="text-[13px] font-bold text-white tracking-[0.08em] uppercase mb-4">Product</h4>
        {[
          ['Product', '#product'],
          ['Decisions', '#decisions'],
          ['Analytics', '#analytics'],
        ].map(([label, href]) => (
          <a key={label} href={href} className="block text-[15px] text-white/70 py-1.5 font-medium hover:text-white">{label}</a>
        ))}
      </div>
      <div>
        <h4 className="text-[13px] font-bold text-white tracking-[0.08em] uppercase mb-4">Contact</h4>
        <a href={WALKTHROUGH_HREF} className="block text-[15px] text-white/70 py-1.5 font-medium hover:text-white">Join the pilot</a>
        <a href={`mailto:${CONTACT_EMAIL}`} className="block text-[15px] text-white/70 py-1.5 font-medium hover:text-white">{CONTACT_EMAIL}</a>
      </div>
    </div>
    <div className="max-w-[1200px] mx-auto px-5 sm:px-8 lg:px-10 border-t border-white/10 mt-12 pt-6 text-[13.5px]">
      <span>© 2026 RestaurantIQ. All rights reserved.</span>
    </div>
  </footer>
);

const Landing = () => {
  // The backend sleeps when idle and takes up to a minute to wake. Start it now,
  // so it is ready by the time a visitor clicks View demo or Sign in.
  useEffect(() => {
    fetch(apiUrl('/health')).catch(() => {
      /* only a head start: the next page handles a server that is down */
    });
  }, []);

  return (
    <div className="bg-surface text-ink min-h-screen">
      <TopNav />
      <Hero />
      <PilotBar />
      <ProductSection />
      <WorkflowSection />
      <AnalyticsShowcase />
      <FinalCTA />
      <Footer />
    </div>
  );
};

export default Landing;
