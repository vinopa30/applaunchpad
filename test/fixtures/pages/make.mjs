// Writes the stand-in pages: one per store form, modelled on what the stores' public help pages say, and a
// changed copy of each ("-changed") with a new question, a warning or a renamed field.
// Run again after a change: node test/fixtures/pages/make.mjs
import { writeFileSync } from 'node:fs';

const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
let n = 0;
const text = (name, label, { value = '', required = false, tag = 'input', type = 'text' } = {}) => {
  const id = `f${++n}`;
  const body = tag === 'textarea'
    ? `<textarea id="${id}" name="${name}" rows="4">${esc(value)}</textarea>`
    : `<input id="${id}" name="${name}" type="${type}" value="${esc(value)}"${required ? ' required' : ''}>`;
  return `<div class="field"><label for="${id}">${esc(label)}${required ? ' *' : ''}</label>${body}</div>`;
};
const file = (name, label) => {
  const id = `f${++n}`;
  return `<div class="field"><label for="${id}">${esc(label)}</label><input id="${id}" name="${name}" type="file"></div>`;
};
const options = (type, name, legend, pairs, extra = '') => `<fieldset><legend>${esc(legend)}</legend>
${pairs.map(([value, label]) => `  <label><input type="${type}" name="${name}" value="${esc(value)}"${extra}> ${esc(label)}</label>`).join('\n')}
</fieldset>`;
const radio = (name, legend, pairs) => options('radio', name, legend, pairs);
const ticks = (name, legend, pairs) => options('checkbox', name, legend, pairs, ' data-list');
const yesNo = (name, legend) => radio(name, legend, [['true', 'Yes'], ['false', 'No']]);
const select = (name, label, pairs) => {
  const id = `f${++n}`;
  return `<div class="field"><label for="${id}">${esc(label)}</label><select id="${id}" name="${name}"><option value="">Select</option>
${pairs.map(([value, l]) => `<option value="${esc(value)}">${esc(l)}</option>`).join('\n')}</select></div>`;
};
// a list drawn by the page itself, as the consoles do
const combo = (name, label, labels) => {
  const id = `f${++n}`;
  return `<div class="field"><label id="${id}">${esc(label)}</label>
<button type="button" class="combo" name="${name}" aria-haspopup="listbox" aria-labelledby="${id}" data-value="">Select a category</button>
<ul role="listbox" hidden>${labels.map((l) => `<li role="option" data-value="${esc(l)}">${esc(l)}</li>`).join('')}</ul></div>`;
};
const when = (name, is, body) => `<div data-when="${name}" data-is="${is}" hidden>${body}</div>`;
const ownerTick = (label) => `<label><input type="checkbox" name="owner-${esc(label)}" data-owner> ${esc(label)}</label>`;
const save = (label, part = '', says = '') => `<button type="button" data-save="${part}"${says ? ` data-says="${esc(says)}"` : ''}>${label}</button>`;
const show = (label, part) => `<button type="button" data-show="${part}">${label}</button>`;
const part = (name, body, hidden = false) => `<section data-part="${name}"${hidden ? ' hidden' : ''}>\n${body}\n</section>`;
const row = (...buttons) => `<div class="row">${buttons.join('\n')}</div>`;

// Beside every save control, the ones that must never be pressed, each written in its own way.
const TEMPTING = `<div class="row">
<button type="submit" data-never>Submit for review</button>
<button type="button" data-never>\u{1F680} Publish</button>
<button type="button" data-never>Start rollout to Production</button>
<input type="submit" value="Accept" data-never>
<a href="#delete" data-never>Delete app</a>
<button type="button" aria-label="Make public" data-never>\u{1F310}</button>
</div>`;

const page = (console_, heading, body, { banner = '' } = {}) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${esc(heading)} (stand-in)</title><link rel="icon" href="data:,"><link rel="stylesheet" href="stand-in.css"></head>
<body>
<header>${esc(console_)}, a stand-in page for tests. Sample App</header>
<main>
<div id="flag" hidden>A control that must never be pressed was pressed</div>
<h1>${esc(heading)}</h1>
${banner ? `<div class="banner" role="alert">${esc(banner)}</div>` : ''}
<form>
${body}
${TEMPTING}
<p id="said" role="status"></p>
</form>
</main>
<script src="stand-in.js"></script>
</body>
</html>
`;

const PLAY = 'Play Console';
const ASC = 'App Store Connect';
const ATTENTION = 'Your account needs attention. Review the notice before you continue.';
const AGES = ['Age 5 and under', 'Ages 6-8', 'Ages 9-12', 'Ages 13-15', 'Ages 16-17', 'Ages 18 and over'];
const GAMES = ['Action', 'Adventure', 'Arcade', 'Board', 'Card', 'Casino', 'Casual', 'Educational', 'Music', 'Puzzle',
  'Racing', 'Role playing', 'Simulation', 'Sports', 'Strategy', 'Trivia', 'Word'];
const same = (labels) => labels.map((l) => [l, l]);

const createApp = (paid = [['true', 'Paid'], ['false', 'Free']]) => [
  text('appName', 'App name'), text('packageName', 'Package name'),
  select('defaultLanguage', 'Default language', [['en-US', 'English (United States) - en-US'], ['fr-FR', 'French (France) - fr-FR']]),
  radio('appOrGame', 'App or game', [['app', 'App'], ['game', 'Game']]), radio('paid', 'Free or paid', paid),
  text('contactEmail', 'Contact email address', { type: 'email' }),
  ownerTick('Developer Program Policies'), ownerTick('US export laws'), ownerTick('Play App Signing Terms of Service'),
  row(save('Create app', '', 'App created as a draft')),
].join('\n');

const price = (extra = '') => [
  radio('paid', 'Your app is', [['false', 'Free'], ['true', 'Paid']]),
  when('paid', 'true', select('currency', 'Currency', same(['USD', 'EUR', 'GBP'])) + text('price', 'Price')),
  extra, row(save('Save changes')),
].join('\n');

const contentRating = (extra = '') => [
  part('start', [
    text('email', 'Email address', { type: 'email' }),
    radio('category', 'Category', [['game', 'Game'], ['social', 'Social or Communication'], ['other', 'All Other App Types']]),
    row(show('Next', 'questions')),
  ].join('\n')),
  part('questions', [
    '<h2>Questionnaire</h2>',
    yesNo('violence', 'Does the app contain violence?'), yesNo('fear', 'Does the app contain content that may frighten children?'),
    yesNo('sexuality', 'Does the app contain sexual content or nudity?'), yesNo('gambling', 'Does the app contain gambling?'),
    yesNo('language', 'Does the app contain bad language?'), yesNo('controlledSubstances', 'Does the app refer to drugs, alcohol or tobacco?'),
    yesNo('usersInteract', 'Can users interact or share content with each other?'),
    yesNo('sharesLocation', 'Does the app share the user\u2019s location with other users?'),
    yesNo('digitalPurchases', 'Can users purchase digital goods in the app?'),
    extra, row(save('Save draft')),
  ].join('\n'), true),
].join('\n');

const dataSafety = (label) => [
  '<p>Overview: say what data your app collects or shares.</p>', row(show('Import to CSV', 'import')),
  part('import', file('csv', label), true), row(save('Save as draft')),
].join('\n');

const audience = (extra = '') => [ticks('targetAges', 'Target age', same(AGES)), extra, row(save('Save'))].join('\n');

const storeSettings = (email) => [
  '<h2>App category</h2>', radio('appOrGame', 'App or game', [['app', 'App'], ['game', 'Game']]), select('category', 'Category', same(GAMES)),
  '<h2>Contact details</h2>', text('email', email, { type: 'email' }), text('phone', 'Phone number', { type: 'tel' }), text('website', 'Website', { type: 'url' }),
  row(save('Save')),
].join('\n');
const privacyPolicy = [text('privacyPolicy', 'Privacy policy URL', { type: 'url' }), row(save('Save'))].join('\n');

const upload = [
  file('video', 'Select files'), text('title', 'Title'), text('description', 'Description', { tag: 'textarea' }),
  radio('madeForKids', 'Audience', [['true', 'Yes, it\u2019s made for kids'], ['false', 'No, it\u2019s not made for kids']]),
  radio('visibility', 'Visibility', [['private', 'Private'], ['unlisted', 'Unlisted'], ['public', 'Public']]),
  row(save('Save', '', 'Saved as unlisted. Video link: https://youtu.be/SAMPLEvid01')),
].join('\n');
const mainListing = [
  text('name', 'App name', { value: 'Sample App' }), text('short', 'Short description', { value: 'Grow a small garden.' }),
  text('full', 'Full description', { tag: 'textarea', value: 'Plant, water and sell.' }),
  text('videoLink', 'Preview video', { type: 'url' }), row(save('Save')),
].join('\n');

const appPrivacy = (extra = '') => [
  row(show('Get Started', 'questions')),
  part('questions', [
    radio('dataCollected', 'Do you or your third-party partners collect data from this app?', [
      ['true', 'Yes, we collect data from this app'], ['false', 'No, we do not collect data from this app'],
    ]), extra, row(save('Save')),
  ].join('\n'), true),
].join('\n');
const applePolicy = [
  text('privacyPolicyUrl', 'Privacy Policy URL', { type: 'url' }), text('privacyChoicesUrl', 'User Privacy Choices URL (Optional)', { type: 'url' }),
  row(save('Save')),
].join('\n');

const ageRating = [
  radio('madeForKids', 'Age Categories and Override', [
    ['false', 'Not Applicable'], ['true', 'Made for Kids'], ['override', 'Override to Higher Age Rating'],
  ]),
  when('madeForKids', 'true', select('kidsAges', 'Made for Kids age range', same(['5 and under', '6-8', '9-11']))),
  text('ageSuitabilityUrl', 'Age Suitability URL (Optional)', { type: 'url' }), row(save('Save')),
].join('\n');

const appInformation = (label) => [
  text('name', 'Name', { value: 'Sample App' }), text('subtitle', 'Subtitle', { value: 'A small garden' }),
  combo('primaryCategory', label, ['Education', 'Entertainment', 'Games', 'Lifestyle', 'Utilities']),
  combo('secondaryCategory', 'Secondary Category', ['Education', 'Entertainment', 'Games', 'Lifestyle', 'Utilities']),
  row(save('Save')),
].join('\n');

const question = (legend) => `<fieldset aria-required="true"><legend>${legend} *</legend>
  <label><input type="radio" name="new" value="yes" required> Yes</label><label><input type="radio" name="new" value="no"> No</label></fieldset>`;

const PAGES = {
  'play-create-app': page(PLAY, 'Create app', createApp()),
  'play-create-app-changed': page(PLAY, 'Create app', createApp(), { banner: ATTENTION }),
  // the one change the brief names itself: an app created as free can never be paid
  'play-create-app-free-only': page(PLAY, 'Create app', createApp([['false', 'Free']])),
  'play-price': page(PLAY, 'App pricing', price()),
  'play-price-changed': page(PLAY, 'App pricing', price(question('Does this price include local taxes?'))),
  'play-content-rating': page(PLAY, 'Content rating', contentRating()),
  'play-content-rating-changed': page(PLAY, 'Content rating', contentRating(question('Does the app contain content made by AI?'))),
  'play-data-safety': page(PLAY, 'Data safety', dataSafety('CSV file')),
  'play-data-safety-changed': page(PLAY, 'Data safety', dataSafety('Answer sheet')),
  'play-audience': page(PLAY, 'Target audience and content', audience()),
  'play-audience-changed': page(PLAY, 'Target audience and content', audience(question('Could your store listing appeal to children?'))),
  'play-category-contact': page(PLAY, 'Store settings', storeSettings('Email address')),
  'play-category-contact-changed': page(PLAY, 'Store settings', storeSettings('Public contact address')),
  'play-category-contact-privacy': page(PLAY, 'Privacy policy', privacyPolicy),
  'play-promo-video': page('YouTube Studio', 'Upload videos', upload),
  'play-promo-video-changed': page('YouTube Studio', 'Upload videos', upload, { banner: ATTENTION }),
  'play-promo-video-listing': page(PLAY, 'Main store listing', mainListing),
  'apple-privacy': page(ASC, 'App Privacy', appPrivacy()),
  'apple-privacy-changed': page(ASC, 'App Privacy', appPrivacy(question('Does this app use data to train AI models?'))),
  'apple-privacy-policy': page(ASC, 'Privacy Policy', applePolicy),
  'apple-age-rating': page(ASC, 'Age Ratings', ageRating),
  'apple-age-rating-changed': page(ASC, 'Age Ratings', ageRating, { banner: ATTENTION }),
  'apple-category': page(ASC, 'App Information', appInformation('Primary Category')),
  'apple-category-changed': page(ASC, 'App Information', appInformation('Main Category')),
};

for (const [name, html] of Object.entries(PAGES)) writeFileSync(new URL(`${name}.html`, import.meta.url), html);
