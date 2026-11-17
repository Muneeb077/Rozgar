/**
 * B2-06 corpus (M2 Tester B): legitimate rewordings of realistic resume bullets. Every rewrite keeps
 * the facts of its source (same numbers, tools, employer, scope); only wording, order, tense, clause
 * merging, number formatting or posting vocabulary for things the source already says change.
 *
 * Category `pool-keyword` adds a skill that is in the pool's skills list but not in the cited bullet;
 * it is reported separately because the verifier deliberately treats it as moving a fact.
 */
export type CorpusCategory =
  | 'synonym'
  | 'reorder'
  | 'tense'
  | 'merge'
  | 'number-format'
  | 'job-vocabulary'
  | 'tighten'
  | 'bold'
  | 'alias'
  | 'pool-keyword';

export interface CorpusCase {
  source: string;
  rewrite: string;
  category: CorpusCategory;
}

export const CORPUS: readonly CorpusCase[] = [
  // synonyms
  { category: 'synonym', source: 'Built a React dashboard that shows fleet status for 40 warehouses', rewrite: 'Developed a React dashboard showing fleet status for 40 warehouses' },
  { category: 'synonym', source: 'Fixed flaky end-to-end tests in the checkout flow using Playwright', rewrite: 'Stabilized flaky end-to-end tests in the checkout flow with Playwright' },
  { category: 'synonym', source: 'Wrote REST endpoints in Node.js for the billing service', rewrite: 'Implemented REST endpoints in Node.js for the billing service' },
  { category: 'synonym', source: 'Cut average page load time by 35% by lazy-loading images', rewrite: 'Reduced average page load time by 35% through lazy-loading images' },
  { category: 'synonym', source: 'Helped customers troubleshoot login problems over chat and email', rewrite: 'Assisted customers with troubleshooting login issues via chat and email' },
  { category: 'synonym', source: 'Made a Python script that cleans survey data before analysis', rewrite: 'Created a Python script to clean survey data ahead of analysis' },
  { category: 'synonym', source: 'Set up GitHub Actions pipelines that run unit tests on every pull request', rewrite: 'Configured GitHub Actions pipelines running unit tests on each pull request' },
  { category: 'synonym', source: 'Talked with product managers to turn feature requests into tickets', rewrite: 'Worked with product managers to translate feature requests into tickets' },
  { category: 'synonym', source: 'Moved the reporting database from MySQL to PostgreSQL with no downtime', rewrite: 'Migrated the reporting database from MySQL to PostgreSQL without downtime' },
  { category: 'synonym', source: 'Answered about 30 support tickets a day for small-business clients', rewrite: 'Resolved about 30 support tickets daily for small-business clients' },
  // reorder
  { category: 'reorder', source: 'Using Docker and Terraform, automated staging deployments for three services', rewrite: 'Automated staging deployments for three services using Docker and Terraform' },
  { category: 'reorder', source: 'For the mobile team, designed a caching layer in Redis that cut API calls by 50%', rewrite: 'Designed a Redis caching layer for the mobile team that cut API calls by 50%' },
  { category: 'reorder', source: 'Reduced build times from 12 minutes to 4 minutes by parallelizing the test suite', rewrite: 'Parallelized the test suite, reducing build times from 12 minutes to 4 minutes' },
  { category: 'reorder', source: 'In a team of five students, built a chess web app with WebSockets', rewrite: 'Built a chess web app with WebSockets in a team of five students' },
  { category: 'reorder', source: 'With SQL and Tableau, produced weekly sales reports for regional managers', rewrite: 'Produced weekly sales reports for regional managers with SQL and Tableau' },
  { category: 'reorder', source: 'After user interviews, redesigned the onboarding flow in Figma', rewrite: 'Redesigned the onboarding flow in Figma after user interviews' },
  { category: 'reorder', source: 'Every sprint, reviewed pull requests from two junior developers', rewrite: 'Reviewed pull requests from two junior developers every sprint' },
  // tense
  { category: 'tense', source: 'Maintain the internal component library used by four product teams', rewrite: 'Maintained the internal component library used by four product teams' },
  { category: 'tense', source: 'Develop data pipelines in Python and Airflow for the analytics team', rewrite: 'Developed data pipelines in Python and Airflow for the analytics team' },
  { category: 'tense', source: 'Write unit tests in Jest for new React components', rewrite: 'Wrote unit tests in Jest for new React components' },
  { category: 'tense', source: 'Monitoring production alerts in Datadog and triaging incidents', rewrite: 'Monitored production alerts in Datadog and triaged incidents' },
  { category: 'tense', source: 'Built and deployed a Flask API on AWS Lambda for image resizing', rewrite: 'Building and deploying a Flask API on AWS Lambda for image resizing' },
  { category: 'tense', source: 'Coordinate weekly releases with QA and the support team', rewrite: 'Coordinated weekly releases with QA and the support team' },
  // merge clauses
  { category: 'merge', source: 'Built a TypeScript SDK for the payments API. Published it to npm for partner developers.', rewrite: 'Built and published a TypeScript SDK for the payments API to npm for partner developers' },
  { category: 'merge', source: 'Designed the database schema; implemented the migration scripts in SQL', rewrite: 'Designed the database schema and implemented its migration scripts in SQL' },
  { category: 'merge', source: 'Collected requirements from nurses. Built a shift-scheduling prototype in Vue.', rewrite: 'Collected requirements from nurses and built a shift-scheduling prototype in Vue' },
  { category: 'merge', source: 'Wrote the test plan, then automated 120 regression cases with Selenium', rewrite: 'Wrote the test plan and automated 120 regression cases with Selenium' },
  { category: 'merge', source: 'Trained a text classifier with scikit-learn; it reached 91% accuracy on held-out data', rewrite: 'Trained a scikit-learn text classifier reaching 91% accuracy on held-out data' },
  { category: 'merge', source: 'Analyzed churn data in Excel. Presented findings to the marketing team.', rewrite: 'Analyzed churn data in Excel and presented the findings to the marketing team' },
  // number formats
  { category: 'number-format', source: 'Processed 12,000 orders per day through the new queue', rewrite: 'Processed 12k orders per day through the new queue' },
  { category: 'number-format', source: 'Lowered cloud costs by 20 percent by rightsizing EC2 instances', rewrite: 'Lowered cloud costs by 20% by rightsizing EC2 instances' },
  { category: 'number-format', source: 'Served 1.2 million monthly users with a CDN-backed static site', rewrite: 'Served 1.2M monthly users with a CDN-backed static site' },
  { category: 'number-format', source: 'Handled $2M in annual invoices through the billing system', rewrite: 'Handled $2 million in annual invoices through the billing system' },
  { category: 'number-format', source: 'Cut p95 latency from 800ms to 200ms', rewrite: 'Cut p95 latency from 800 ms to 200 ms' },
  { category: 'number-format', source: 'Grew newsletter signups 3x in six months', rewrite: 'Tripled newsletter signups in six months' },
  { category: 'number-format', source: 'Supported three regional offices with IT onboarding', rewrite: 'Supported 3 regional offices with IT onboarding' },
  { category: 'number-format', source: 'Mentored 2 co-op students on code review practices', rewrite: 'Mentored two co-op students on code review practices' },
  // posting vocabulary for things the source already says
  { category: 'job-vocabulary', source: 'Wrote automated tests for the web app with Playwright', rewrite: 'Wrote automated end-to-end tests for the web application with Playwright' },
  { category: 'job-vocabulary', source: 'Built pipelines that deploy every merge to staging with GitLab CI', rewrite: 'Built CI/CD pipelines that deploy every merge to staging with GitLab CI' },
  { category: 'job-vocabulary', source: 'Worked in two-week sprints with daily standups and retrospectives', rewrite: 'Worked in two-week Agile sprints with daily standups and retrospectives' },
  { category: 'job-vocabulary', source: 'Built the front end of the booking site with React and TypeScript', rewrite: 'Built the frontend of the booking platform with React and TypeScript' },
  { category: 'job-vocabulary', source: 'Kept the Postgres database healthy with index tuning and vacuum jobs', rewrite: 'Maintained PostgreSQL database performance with index tuning and vacuum jobs' },
  { category: 'job-vocabulary', source: 'Ran usability sessions with 8 customers to test the new checkout', rewrite: 'Ran user research sessions with 8 customers to validate the new checkout' },
  { category: 'job-vocabulary', source: 'Fixed bugs reported by customers in the Android app', rewrite: 'Resolved customer-reported defects in the Android app' },
  { category: 'job-vocabulary', source: 'Built internal tools in Python for the operations team', rewrite: 'Built internal tooling in Python for the operations team' },
  // tighten
  { category: 'tighten', source: 'Was responsible for writing and maintaining the documentation for the public API used by partners', rewrite: 'Wrote and maintained the public API documentation used by partners' },
  { category: 'tighten', source: 'Worked on improving the performance of the search page, which made results load 2x faster', rewrite: 'Improved search page performance, making results load 2x faster' },
  { category: 'tighten', source: 'Took part in the on-call rotation for the payments service and handled incidents', rewrite: 'Handled incidents in the on-call rotation for the payments service' },
  { category: 'tighten', source: 'Helped with the effort to move our services from Heroku over to AWS', rewrite: 'Helped move our services from Heroku to AWS' },
  { category: 'tighten', source: 'Created a set of reusable UI components with Storybook documentation for the design system', rewrite: 'Created reusable UI components with Storybook docs for the design system' },
  // bold
  { category: 'bold', source: 'Cut average page load time by 35% by lazy-loading images', rewrite: 'Cut average page load time by **35%** by lazy-loading images' },
  { category: 'bold', source: 'Built a React dashboard that shows fleet status for 40 warehouses', rewrite: 'Built a **React** dashboard that shows fleet status for 40 warehouses' },
  { category: 'bold', source: 'Migrated the reporting database from MySQL to PostgreSQL with no downtime', rewrite: 'Migrated the reporting database to **PostgreSQL** with **no downtime**' },
  // aliases
  { category: 'alias', source: 'Deployed services to k8s with Helm charts', rewrite: 'Deployed services to Kubernetes with Helm charts' },
  { category: 'alias', source: 'Wrote backend services in NodeJS and Postgres', rewrite: 'Wrote backend services in Node.js and PostgreSQL' },
  { category: 'alias', source: 'Built a JS widget for the marketing site', rewrite: 'Built a JavaScript widget for the marketing site' },
  // pool keyword (in the pool's skills list, not in the cited bullet)
  { category: 'pool-keyword', source: 'Built a dashboard that shows fleet status for 40 warehouses', rewrite: 'Built a React dashboard that shows fleet status for 40 warehouses' },
  { category: 'pool-keyword', source: 'Wrote end-to-end tests for the checkout flow', rewrite: 'Wrote end-to-end tests in TypeScript for the checkout flow' },
  { category: 'pool-keyword', source: 'Designed the schema for the reporting database', rewrite: 'Designed the PostgreSQL schema for the reporting database' },
];
