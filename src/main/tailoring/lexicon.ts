/**
 * Built-in vocabulary for the grounding verifier and match scoring (no AI):
 *
 * - `TECH_TERMS`: technologies, tools, platforms, methods and certifications that count as a *skill
 *   claim* when they appear in a rewritten bullet (case-insensitive, also lower-case `kubernetes`,
 *   `rust`, `go`).
 * - `SKILL_ALIASES`: equivalent spellings (`k8s` = Kubernetes, `Postgres` = PostgreSQL).
 * - `TITLE_WORDS` / `CREDENTIAL_WORDS` / `SCOPE_WORDS`: seniority, degrees and scope inflations
 *   (`Senior`, `PhD`, `led`) that must be in the cited source.
 * - `SAFE_LEADING_WORDS`: capitalized words that may start a sentence without being a claim.
 */
import { skillKey, words } from './text';

export const TECH_TERMS: readonly string[] = [
  // Languages
  'JavaScript', 'TypeScript', 'Python', 'Java', 'Kotlin', 'Scala', 'Go', 'Golang', 'Rust', 'C', 'C++', 'C#', 'F#',
  'Objective-C', 'Swift', 'Ruby', 'PHP', 'Perl', 'R', 'MATLAB', 'Julia', 'Haskell', 'Elixir', 'Erlang', 'Clojure',
  'Dart', 'Lua', 'Groovy', 'Bash', 'Shell', 'PowerShell', 'SQL', 'PL/SQL', 'T-SQL', 'NoSQL', 'GraphQL', 'HTML',
  'HTML5', 'CSS', 'CSS3', 'Sass', 'SCSS', 'Less', 'Solidity', 'COBOL', 'Fortran', 'Assembly', 'VBA', 'Visual Basic',
  'Verilog', 'VHDL', 'Prolog', 'OCaml', 'WebAssembly', 'Zig',
  // Frontend
  'React', 'React Native', 'Redux', 'Next.js', 'Vue', 'Vue.js', 'Nuxt', 'Angular', 'AngularJS', 'Svelte', 'SvelteKit',
  'Ember', 'jQuery', 'Bootstrap', 'Tailwind', 'Tailwind CSS', 'Material UI', 'Chakra UI', 'Vite', 'Webpack', 'Babel',
  'Rollup', 'esbuild', 'Storybook', 'Three.js', 'D3', 'D3.js', 'Electron', 'Flutter', 'Ionic', 'Xamarin', 'SwiftUI',
  'Jetpack Compose', 'Remix', 'Gatsby', 'Astro', 'Zustand', 'MobX', 'RxJS', 'Figma', 'Sketch',
  // Backend / frameworks
  'Node.js', 'Express', 'Express.js', 'NestJS', 'Fastify', 'Koa', 'Deno', 'Bun', 'Django', 'Flask', 'FastAPI', 'Spring',
  'Spring Boot', 'Hibernate', 'Rails', 'Ruby on Rails', 'Laravel', 'Symfony', '.NET', 'ASP.NET', 'Entity Framework',
  'gRPC', 'REST', 'RESTful APIs', 'SOAP', 'WebSockets', 'Socket.IO', 'tRPC', 'Prisma', 'Sequelize', 'TypeORM',
  'Celery', 'RabbitMQ', 'Kafka', 'Apache Kafka', 'ActiveMQ', 'NATS', 'ZeroMQ', 'Microservices', 'Serverless',
  'OAuth', 'OAuth2', 'JWT', 'SAML', 'OpenID Connect', 'Keycloak', 'Auth0', 'Stripe', 'Twilio',
  // Data stores
  'MongoDB', 'MySQL', 'PostgreSQL', 'SQLite', 'Redis', 'Memcached', 'Cassandra', 'DynamoDB', 'Elasticsearch',
  'OpenSearch', 'Solr', 'Neo4j', 'CouchDB', 'Firebase', 'Firestore', 'Supabase', 'Oracle', 'SQL Server',
  'MariaDB', 'Snowflake', 'BigQuery', 'Redshift', 'Databricks', 'ClickHouse', 'InfluxDB', 'TimescaleDB',
  'CockroachDB', 'HBase', 'Hive', 'Teradata',
  // Cloud / DevOps
  'AWS', 'Amazon Web Services', 'EC2', 'S3', 'Lambda', 'ECS', 'EKS', 'RDS', 'CloudFormation', 'CloudWatch',
  'Azure', 'Microsoft Azure', 'GCP', 'Google Cloud', 'Google Cloud Platform', 'Heroku', 'Vercel', 'Netlify',
  'DigitalOcean', 'Cloudflare', 'Docker', 'Kubernetes', 'Helm', 'OpenShift', 'Terraform', 'Pulumi', 'Ansible',
  'Chef', 'Puppet', 'Vagrant', 'Jenkins', 'GitHub Actions', 'GitLab CI', 'CircleCI', 'Travis CI', 'Argo CD',
  'ArgoCD', 'Spinnaker', 'CI/CD', 'Nginx', 'Apache', 'Linux', 'Unix', 'Windows Server', 'Prometheus', 'Grafana',
  'Datadog', 'New Relic', 'Splunk', 'ELK', 'Kibana', 'Logstash', 'Sentry', 'PagerDuty', 'Istio', 'Envoy',
  'Consul', 'Vault', 'Git', 'GitHub', 'GitLab', 'Bitbucket', 'SVN', 'Jira', 'Confluence',
  // Data / ML
  'Pandas', 'NumPy', 'SciPy', 'scikit-learn', 'TensorFlow', 'PyTorch', 'Keras', 'JAX', 'XGBoost', 'LightGBM',
  'Hugging Face', 'Transformers', 'LangChain', 'OpenCV', 'spaCy', 'NLTK', 'Spark', 'Apache Spark', 'PySpark',
  'Hadoop', 'Airflow', 'Apache Airflow', 'dbt', 'Kafka Streams', 'Flink', 'Tableau', 'Power BI', 'Looker',
  'Excel', 'Jupyter', 'MLflow', 'Kubeflow', 'SageMaker', 'Vertex AI', 'LLM', 'LLMs', 'NLP', 'Computer Vision',
  'Deep Learning', 'Machine Learning', 'Reinforcement Learning', 'ETL', 'Data Warehousing', 'A/B Testing',
  // Testing
  'Jest', 'Mocha', 'Chai', 'Jasmine', 'Karma', 'Cypress', 'Playwright', 'Selenium', 'Puppeteer', 'Vitest',
  'Pytest', 'JUnit', 'TestNG', 'Google Test', 'RSpec', 'Cucumber', 'Postman', 'JMeter', 'Gatling', 'k6',
  'TDD', 'BDD',
  // Business / sales / admin tools
  'Salesforce', 'HubSpot', 'Zendesk', 'SAP', 'NetSuite', 'QuickBooks', 'Workday', 'Tally', 'Marketo', 'Mailchimp',
  'Google Analytics', 'Google Ads', 'SEO', 'SEM', 'CRM', 'ERP', 'Microsoft Office', 'Word', 'PowerPoint',
  'Outlook', 'SharePoint', 'Asana', 'Trello', 'Notion', 'Slack', 'Monday.com', 'Shopify', 'WordPress',
  'Agile', 'Scrum', 'Kanban', 'Lean', 'Six Sigma', 'ITIL', 'PMP', 'CPA', 'CFA', 'CISSP', 'CCNA', 'Security+',
  'AWS Certified', 'Bilingual', 'French',
  // Security / networking
  'OWASP', 'Penetration Testing', 'SIEM', 'IAM', 'TLS', 'SSL', 'VPN', 'TCP/IP', 'DNS', 'HTTP', 'Networking',
  // Platforms / mobile
  'iOS', 'Android', 'Unity', 'Unreal Engine', 'Arduino', 'Raspberry Pi', 'ROS', 'Blockchain', 'Ethereum', 'Web3',
];

/** alias key → canonical key (`skillKey` of the canonical name). */
const ALIASES: Record<string, string> = {
  js: 'javascript', ecmascript: 'javascript', es6: 'javascript', ts: 'typescript', py: 'python', golang: 'go',
  node: 'nodejs', nodejs: 'nodejs', reactjs: 'react', reactnative: 'reactnative', vuejs: 'vue', vue3: 'vue',
  next: 'nextjs', nextjs: 'nextjs', nuxtjs: 'nuxt', angularjs: 'angular', express: 'expressjs', expressjs: 'expressjs',
  nestjs: 'nestjs', postgres: 'postgresql', psql: 'postgresql', postgre: 'postgresql', mongo: 'mongodb',
  k8s: 'kubernetes', kube: 'kubernetes', gcp: 'googlecloud', googlecloudplatform: 'googlecloud', amazonwebservices: 'aws',
  microsoftazure: 'azure', rest: 'rest', restful: 'rest', restapi: 'rest', restapis: 'rest', restfulapi: 'rest',
  restfulapis: 'rest', oauth2: 'oauth', oauth20: 'oauth', html5: 'html', css3: 'css', tailwindcss: 'tailwind',
  sklearn: 'scikitlearn', scikit: 'scikitlearn', tf: 'tensorflow', apachespark: 'spark', pyspark: 'spark',
  apacheairflow: 'airflow', apachekafka: 'kafka', githubactions: 'githubactions', gitlabci: 'gitlabci',
  gitlabcicd: 'gitlabci', cicd: 'cicd', ci: 'cicd', d3js: 'd3', threejs: 'threejs', socketio: 'socketio',
  gtest: 'googletest', googletest: 'googletest', msoffice: 'microsoftoffice', office365: 'microsoftoffice',
  microsoft365: 'microsoftoffice', powerbi: 'powerbi', ms_excel: 'excel', msexcel: 'excel', microsoftexcel: 'excel',
  llms: 'llm', largelanguagemodels: 'llm', ml: 'machinelearning', dl: 'deeplearning', cv: 'computervision',
  websocket: 'websockets', argocd: 'argocd', springboot: 'springboot', rubyonrails: 'rails', rails: 'rails',
  aspnet: 'aspnet', net: 'net', dotnet: 'net', netcore: 'net', csharp: 'c#', cpp: 'c++', cplusplus: 'c++',
};

/** Canonical comparison key of a skill name, aliases resolved. */
export function canonicalSkillKey(s: string): string {
  const k = skillKey(s);
  return ALIASES[k] ?? k;
}

/** Each lexicon term as a word sequence, longest first (multi-word terms win). */
export const TECH_TERM_WORDS: readonly { term: string; words: string[] }[] = TECH_TERMS.map((term) => ({ term, words: words(term) }))
  .filter((t) => t.words.length > 0)
  .sort((a, b) => b.words.length - a.words.length);

/**
 * Ordinary English words that are also a technology name or alias (`go`, `rust`, `next`, `net`).
 * In a source text they back the technology only in its technical form (`Go`, `.NET`, `Next.js`,
 * `Spring Boot`); in a rewrite the lower-case word is still a skill claim (an ATS matches keywords
 * case-insensitively), allowed only where the source uses the same word (B2-B01, B2-B02).
 */
export const AMBIGUOUS_WORDS: ReadonlySet<string> = new Set([
  'c', 'r', 'go', 'swift', 'rust', 'less', 'chef', 'puppet', 'spring', 'lean', 'word', 'excel', 'unity', 'vault',
  'consul', 'lambda', 'apache', 'hive', 'spark', 'flink', 'remix', 'astro', 'bun', 'ember', 'express', 'shell',
  'assembly', 'slack', 'notion', 'transformers', 'oracle', 'tally', 'outlook', 'sketch', 'dart', 'helm', 'envoy',
  'sentry', 'chai', 'karma', 'mocha', 'cucumber', 'jest', 'ruby', 'julia', 'rails', 'electron', 'ionic', 'babel',
  'vite', 'storybook', 'prisma', 'celery', 'react', 'bootstrap', 'hibernate', 'flask', 'flutter', 'soap', 'stripe',
  'snowflake', 'cypress', 'jasmine', 'postman', 'sass', 'bash', 'angular', 'zig', 'rollup', 'tailwind', 'looker',
  // Alias-only words (`next` → Next.js, `node` → Node.js) and short acronyms.
  'next', 'node', 'net', 'rest', 'ci', 'cv', 'ml', 'dl', 'tf', 'ts', 'js', 'py',
]);

/**
 * Ambiguous words common enough in plain English that a lower-case use is a skill claim only where
 * it reads as one: in a skill list ("in go and rust", "with word, excel"), before a technical noun
 * ("go services", "excel macros"), or when the job or the pool names that skill. "the rest of",
 * "go live", "less than" stay ordinary words.
 */
export const COMMON_ENGLISH_WORDS: ReadonlySet<string> = new Set([
  'go', 'less', 'word', 'express', 'excel', 'rest', 'net', 'spring', 'swift', 'lean', 'notion', 'unity',
  'assembly', 'sketch', 'slack', 'outlook', 'shell',
]);

/** Alias-only words: lower-case `next` / `node` is never a claim by itself (the technology is `Next.js` / `Node.js`). */
export const ALIAS_ONLY_WORDS: ReadonlySet<string> = new Set(['next', 'node']);

/** Well-known employers. */
const KNOWN_EMPLOYERS = [
  'google', 'alphabet', 'amazon', 'microsoft', 'apple', 'meta', 'facebook', 'netflix', 'shopify', 'ibm', 'deloitte',
  'kpmg', 'pwc', 'accenture', 'rbc', 'scotiabank', 'cibc', 'bmo', 'telus', 'rogers', 'wealthsimple', 'uber', 'lyft',
  'airbnb', 'tesla', 'nvidia', 'intel', 'amd', 'cisco', 'adobe', 'twitter', 'linkedin', 'openai', 'anthropic',
  'spotify', 'samsung', 'sony', 'huawei', 'tiktok', 'bytedance', 'databricks', 'palantir', 'mckinsey', 'bain',
  'bcg', 'goldman', 'jpmorgan', 'blackberry', 'opentext', 'lululemon', 'loblaw', 'loblaws', 'manulife', 'sunlife',
  'desjardins', 'cgi', 'nasa', 'spacex', 'paypal', 'ebay', 'qualcomm', 'siemens', 'bombardier', 'ubisoft',
  'pinterest', 'reddit', 'dropbox', 'atlassian', 'doordash', 'instacart', 'coinbase', 'walmart', 'costco', 'boeing',
  'airbus', 'pfizer', 'toyota', 'honda', 'bloomberg', 'citadel', 'deepmind', 'yahoo', 'zoom', 'twitch', 'snapchat',
  'nokia', 'ericsson', 'capgemini', 'infosys', 'wipro', 'tcs', 'cognizant', 'hsbc', 'barclays', 'citibank',
];
/** Well-known schools. */
const KNOWN_SCHOOLS = [
  'mit', 'stanford', 'harvard', 'oxford', 'cambridge', 'waterloo', 'mcgill', 'ubc', 'uoft', 'dalhousie', 'yale',
  'princeton', 'berkeley', 'caltech', 'mcmaster', 'queens', 'ivey', 'rotman', 'schulich', 'concordia', 'ryerson',
];

/**
 * Round 4 (B2-X01): organisation names (employers and schools). A rewritten bullet may not mention
 * one more often than its cited source does.
 */
export const KNOWN_ORGANISATIONS: ReadonlySet<string> = new Set([...KNOWN_EMPLOYERS, ...KNOWN_SCHOOLS]);

/**
 * Round 4 (B2-X01): words of company-named products ("Stripe", "Shopify", "Salesforce", "GitLab CI",
 * "AWS"). Like `KNOWN_ORGANISATIONS`, a rewrite may not mention one more often than its cited source
 * (so a brand skill is never added from a sibling bullet).
 */
export const BRAND_WORDS: ReadonlySet<string> = new Set([
  'stripe', 'twilio', 'auth0', 'mongodb', 'heroku', 'vercel', 'netlify', 'digitalocean', 'cloudflare', 'datadog',
  'relic', 'splunk', 'pagerduty', 'github', 'gitlab', 'bitbucket', 'atlassian', 'salesforce', 'hubspot', 'zendesk',
  'sap', 'netsuite', 'quickbooks', 'intuit', 'workday', 'marketo', 'mailchimp', 'asana', 'trello', 'slack', 'shopify',
  'figma', 'oracle', 'snowflake', 'supabase', 'firebase', 'aws', 'gcp', 'azure', 'wordpress',
]);

/**
 * Round 5 (B2-E05, user decision 2026-11-17): technologies that are **not** brands. Every other pool
 * skill written with a capital letter ("Okta", "Plaid", "Tableau", "Docker", "Jira", "Kafka") counts
 * as an organisation/brand name for the brand-name rule, so it is never added to a bullet (or a cited
 * letter sentence) from a sibling bullet. Only languages, open standards and methods, and community
 * open-source frameworks, libraries and databases are listed; anything else errs strict (a brand).
 * Keys are `canonicalSkillKey` values.
 */
const GENERIC_TECH = [
  // Languages and markup
  'JavaScript', 'TypeScript', 'Python', 'Java', 'Kotlin', 'Scala', 'Go', 'Rust', 'C', 'C++', 'C#', 'F#', 'Objective-C',
  'Swift', 'Ruby', 'PHP', 'Perl', 'R', 'Julia', 'Haskell', 'Elixir', 'Erlang', 'Clojure', 'Dart', 'Lua', 'Groovy',
  'Bash', 'Shell', 'SQL', 'PL/SQL', 'T-SQL', 'NoSQL', 'GraphQL', 'HTML', 'HTML5', 'CSS', 'CSS3', 'Sass', 'SCSS',
  'Less', 'Solidity', 'COBOL', 'Fortran', 'Assembly', 'Verilog', 'VHDL', 'Prolog', 'OCaml', 'WebAssembly', 'Zig',
  // Open-source frameworks and libraries
  'React', 'React Native', 'Redux', 'Next.js', 'Vue', 'Nuxt', 'Angular', 'Svelte', 'SvelteKit', 'Ember', 'jQuery',
  'Bootstrap', 'Tailwind', 'Tailwind CSS', 'Vite', 'Webpack', 'Babel', 'Rollup', 'esbuild', 'Storybook', 'Three.js',
  'D3', 'Electron', 'Flutter', 'Remix', 'Astro', 'Zustand', 'MobX', 'RxJS', 'Node.js', 'Express.js', 'NestJS',
  'Fastify', 'Koa', 'Deno', 'Bun', 'Django', 'Flask', 'FastAPI', 'Spring', 'Spring Boot', 'Hibernate', 'Rails',
  'Laravel', 'Symfony', 'gRPC', 'Socket.IO', 'tRPC', 'Prisma', 'Sequelize', 'TypeORM', 'Celery', 'RabbitMQ',
  'Pandas', 'NumPy', 'SciPy', 'scikit-learn', 'TensorFlow', 'PyTorch', 'Keras', 'JAX', 'XGBoost', 'LightGBM',
  'OpenCV', 'spaCy', 'NLTK', 'Jupyter', 'Jest', 'Mocha', 'Chai', 'Jasmine', 'Karma', 'Playwright', 'Selenium',
  'Puppeteer', 'Vitest', 'Pytest', 'JUnit', 'TestNG', 'RSpec', 'Cucumber', 'JMeter', 'Gatling',
  // Open-source databases and infrastructure
  'MySQL', 'PostgreSQL', 'SQLite', 'Redis', 'Memcached', 'Cassandra', 'MariaDB', 'Kubernetes', 'Helm', 'Linux',
  'Unix', 'Git', 'Nginx', 'Prometheus', 'Grafana', 'Jenkins', 'Ansible', 'Istio', 'Envoy',
  // Standards, protocols and methods
  'REST', 'RESTful APIs', 'SOAP', 'WebSockets', 'Microservices', 'Serverless', 'OAuth', 'OAuth2', 'JWT', 'SAML',
  'OpenID Connect', 'CI/CD', 'LLM', 'NLP', 'Computer Vision', 'Deep Learning', 'Machine Learning',
  'Reinforcement Learning', 'ETL', 'Data Warehousing', 'A/B Testing', 'TDD', 'BDD', 'SEO', 'SEM', 'CRM', 'ERP',
  'Agile', 'Scrum', 'Kanban', 'Lean', 'Six Sigma', 'OWASP', 'Penetration Testing', 'SIEM', 'IAM', 'TLS', 'SSL',
  'VPN', 'TCP/IP', 'DNS', 'HTTP', 'Networking', 'Blockchain', 'Web3', 'Bilingual', 'French',
];
export const GENERIC_TECH_KEYS: ReadonlySet<string> = new Set(GENERIC_TECH.map(canonicalSkillKey));

/**
 * Well-known employers, schools, places and human languages. A rewrite that names one is making a
 * claim even in lower case ("at google", "and spanish"), so the cited source must have the word.
 */
export const KNOWN_PROPER_NOUNS: ReadonlySet<string> = new Set([
  ...KNOWN_ORGANISATIONS,
  // Places
  'toronto', 'vancouver', 'montreal', 'ottawa', 'calgary', 'edmonton', 'halifax', 'winnipeg', 'canada', 'ontario',
  'quebec', 'alberta', 'usa', 'america', 'london', 'paris', 'berlin', 'tokyo', 'singapore', 'dubai', 'india',
  'europe', 'asia', 'seattle', 'boston', 'chicago', 'california', 'texas',
  // Human languages
  'english', 'spanish', 'french', 'mandarin', 'cantonese', 'chinese', 'hindi', 'urdu', 'punjabi', 'arabic',
  'german', 'portuguese', 'italian', 'japanese', 'korean', 'russian', 'tagalog', 'bengali', 'tamil', 'persian',
  'farsi', 'turkish', 'vietnamese', 'ukrainian', 'dutch', 'greek', 'hebrew', 'swahili', 'gujarati', 'bilingual',
  'trilingual', 'multilingual',
]);

/** Seniority and leadership titles: a claim wherever they appear. */
export const TITLE_WORDS = new Set([
  'senior', 'sr', 'junior', 'jr', 'principal', 'staff', 'manager', 'director', 'head', 'chief', 'vp',
  'vice', 'president', 'architect', 'founder', 'co-founder', 'cofounder', 'cto', 'ceo', 'cfo', 'coo',
  'supervisor', 'intern', 'internship', 'contractor', 'consultant', 'partner', 'executive', 'officer',
  'professor', 'lecturer', 'instructor', 'architects', 'managers', 'directors',
]);

/** Role nouns: a title claim when capitalized or after "as" (`as a data scientist`). */
export const ROLE_WORDS = new Set([
  'engineer', 'developer', 'scientist', 'analyst', 'designer', 'administrator', 'coordinator', 'specialist',
  'associate', 'assistant', 'representative', 'technician', 'researcher', 'programmer', 'tester', 'lead',
]);

export const MONTH_WORDS = new Set([
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november',
  'december', 'jan', 'feb', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'q1', 'q2', 'q3', 'q4',
]);

export const CREDENTIAL_WORDS = new Set([
  'phd', 'ph.d', 'doctorate', 'doctoral', 'masters', "master's", 'master', 'msc', 'm.sc', 'mba', 'meng',
  'm.eng', 'bachelor', "bachelor's", 'bachelors', 'bsc', 'b.sc', 'beng', 'b.eng', 'degree', 'diploma', 'certified',
  'certification', 'certificate', 'licensed', 'license', 'accredited', 'chartered', 'patent', 'patented', 'patents',
  'published', 'publication', 'publications', 'award', 'awarded', 'award-winning', 'scholarship', 'honours',
  'honors', 'valedictorian', 'summa', 'magna', 'laude', 'fellowship', 'fellow', 'nominated', 'winner',
  'champion', 'ranked', 'first-place', 'medal', 'keynote',
  // Canadian / British spellings and further credentials (B2-B03)
  'licence', 'licences', 'licenced', 'licenses', 'licensing', 'licensure', 'postgraduate', 'post-graduate',
  'postgrad', 'dean', 'honour', 'honor', 'honoured', 'honored', 'distinction', 'accreditation', 'certifications',
  'certificates', 'diplomas', 'degrees', 'doctor', 'designation', 'p.eng', 'peng', 'cum',
]);

/** Credential / scope phrases: a claim when the cited source does not have the same phrase. */
export const CLAIM_PHRASES: readonly (readonly string[])[] = [
  ['team', 'of'],
  ['teams', 'of'],
  ['dean', 'list'],
  ['graduate', 'degree'],
  ['graduate', 'studies'],
  ['honour', 'roll'],
  ['honor', 'roll'],
];

/** Scope / ownership inflations ("led", "managed") and absolute claims ("expert", "all"). */
export const SCOPE_WORDS = new Set([
  'led', 'lead', 'leading', 'leads', 'managed', 'manage', 'managing', 'supervised', 'supervising', 'mentored',
  'mentoring', 'directed', 'directing', 'headed', 'spearheaded', 'oversaw', 'overseeing', 'owned', 'founded',
  'co-founded', 'hired', 'trained', 'expert', 'expertise', 'mastery', 'world-class', 'industry-leading',
  'fortune', 'enterprise-wide', 'company-wide', 'org-wide',
  'globally', 'international', 'worldwide', 'revenue', 'profit', 'saved', 'savings', 'promoted', 'promotion',
  // Leadership / ownership verbs and nouns (B2-B03)
  'architected', 'architecting', 'guided', 'guiding', 'championed', 'pioneered', 'orchestrated', 'chaired',
  'coached', 'coaching', 'leadership', 'leader', 'leaders', 'mentor', 'mentors', 'supervise', 'oversee', 'overseen',
  'steered', 'recruited',
]);

/** Capitalized words that may open a sentence without being a claim (beyond `-ed`/`-ing` verbs). */
export const SAFE_LEADING_WORDS = new Set([
  'a', 'an', 'the', 'this', 'these', 'that', 'those', 'our', 'my', 'its', 'their', 'in', 'on', 'for', 'with', 'by',
  'to', 'as', 'at', 'from', 'over', 'using', 'across', 'after', 'during', 'through', 'via', 'and', 'also', 'each',
  'every', 'all', 'both', 'when', 'while', 'where', 'which', 'who', 'it', 'they', 'we', 'i', 'he', 'she',
  'build', 'built', 'design', 'designed', 'develop', 'developed', 'create', 'created', 'implement', 'implemented',
  'integrate', 'integrated', 'test', 'tested', 'write', 'wrote', 'written', 'run', 'ran', 'set', 'made', 'make',
  'add', 'added', 'cut', 'drove', 'grew', 'kept', 'took', 'gave', 'won', 'shipped', 'led', 'own', 'owned',
  'conduct', 'conducted', 'execute', 'executed', 'coordinate', 'coordinated', 'improve', 'improved', 'reduce',
  'reduced', 'automate', 'automated', 'deliver', 'delivered', 'maintain', 'maintained', 'support', 'supported',
  'refactor', 'refactored', 'migrate', 'migrated', 'deploy', 'deployed', 'optimize', 'optimized', 'collaborate',
  'collaborated', 'analyze', 'analyzed', 'analyse', 'analysed', 'research', 'researched', 'review', 'reviewed',
  'validate', 'validated', 'document', 'documented', 'monitor', 'monitored', 'prototype', 'prototyped', 'scale',
  'scaled', 'launch', 'launched', 'contribute', 'contributed', 'participate', 'participated', 'prepare',
  'prepared', 'organize', 'organized', 'plan', 'planned', 'help', 'helped', 'work', 'worked', 'use', 'used',
  'cached', 'enable', 'enabled', 'resolve', 'resolved', 'fix', 'fixed', 'debug', 'debugged', 'train', 'trained',
  'annotate', 'annotated', 'serve', 'served', 'handle', 'handled', 'manage', 'process', 'processed', 'translate',
  'translated', 'communicate', 'communicated', 'present', 'presented', 'assist', 'assisted', 'evaluate',
  'evaluated', 'identify', 'identified', 'find', 'found', 'report', 'reported', 'model', 'modelled', 'modeled',
  'wire', 'wired', 'ensure', 'ensured', 'provide', 'provided', 'produce', 'produced', 'streamline', 'streamlined',
  'increase', 'increased', 'decrease', 'decreased', 'upgrade', 'upgraded', 'replace', 'replaced', 'rebuilt',
  'rewrote', 'redesigned', 'introduce', 'introduced', 'establish', 'established', 'define', 'defined',
  'performed', 'perform', 'applied', 'apply', 'answered', 'answer', 'responded', 'respond', 'sold', 'sell',
  'negotiated', 'closed', 'scheduled', 'drafted', 'compiled', 'tracked', 'audited', 'reconciled', 'onboarded',
  'taught', 'tutored', 'volunteered', 'achieved', 'achieve', 'completed', 'complete', 'earned', 'received',
]);
