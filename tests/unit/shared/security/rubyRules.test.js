// SECF-013: the Ruby and Rails security rule set (epic 29 §3, FR-178).
// AC1: rules/ruby.json covers where("…#{}")/find_by_sql interpolation,
//      params.permit!, html_safe/raw on params, redirect_to params[…],
//      send/constantize/public_send on params, render inline:/file: with
//      params, YAML.load/Marshal.load, system/backticks/%x with interpolation,
//      Kernel#open with a variable, skip_before_action
//      :verify_authenticity_token and config.force_ssl = false.
// AC2: sources are params, request.* and cookies.
// AC3: every rule has a CWE, an OWASP category, a vulnerable and a safe
//      fixture, and its source and licence listed in SOURCES.md.
// AC4: the NFR-059 fixture audit passes for Ruby.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded, defaultGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { readCatalogueFiles, loadCatalogues, RULES_DIR } from '../../../../src/shared/security/catalogue.js';
import { compileCatalogue, matchFile } from '../../../../src/shared/security/matcher.js';
import { auditRules, fixtureFile } from './ruleAudit.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/security');
const SOURCES_MD = path.join(RULES_DIR, 'SOURCES.md');

const entry = () => readCatalogueFiles().find((e) => e.id === 'ruby');
const catalogue = () => entry()?.catalogue;

let compiled = null;
beforeAll(async () => {
  await ensureGrammarsLoaded();
  const { byId } = loadCatalogues();
  compiled = byId.has('ruby') ? compileCatalogue(byId.get('ruby'), defaultGrammars()) : null;
});

const rows = (text, file = 'app/controllers/things_controller.rb') => {
  expect(compiled, 'rules/ruby.json is loaded').not.toBeNull();
  return matchFile({ catalogue: compiled, language: 'ruby', path: file, text, grammars: defaultGrammars() });
};
const only = (text, ruleId) => rows(text).filter((r) => r.rule_id === ruleId);
/** A controller action wrapping `body` (one statement per line, from line 3). */
const action = (...body) => ['class ThingsController < ApplicationController', '  def show', ...body.map((b) => `    ${b}`), '  end', 'end', ''].join('\n');

const RULE_IDS = [
  'rb-sql-interpolation',
  'rb-mass-assignment',
  'rb-html-safe',
  'rb-open-redirect',
  'rb-dynamic-dispatch',
  'rb-render-dynamic',
  'rb-yaml-load',
  'rb-marshal-load',
  'rb-shell-interpolation',
  'rb-kernel-open',
  'rb-csrf-disabled',
  'rb-force-ssl-disabled',
];

describe('rules/ruby.json (AC1)', () => {
  it('exists, runs on ruby files and holds the Ruby and Rails rules', () => {
    const c = catalogue();
    expect(c).toBeDefined();
    expect(c.languages).toEqual(['ruby']);
    expect(c.rules.map((r) => r.id)).toEqual(expect.arrayContaining(RULE_IDS));
  });

  it('where("…#{}") and find_by_sql interpolation, not bound parameters or hash conditions', () => {
    const vuln = action('User.where("name = \'#{params[:name]}\'")', 'User.find_by_sql("SELECT * FROM users WHERE id = #{id}")', 'User.where("id = " + id)');
    expect(only(vuln, 'rb-sql-interpolation').map((r) => [r.start_line, r.arg_kind])).toEqual([[3, 'source'], [4, 'interpolated'], [5, 'interpolated']]);
    const safe = action('User.where("name = ?", params[:name])', 'User.where(name: params[:name])', 'User.find_by_sql(["SELECT * FROM users WHERE id = ?", id])', 'User.where("active = true")');
    expect(only(safe, 'rb-sql-interpolation')).toEqual([]);
  });

  it('params.permit! mass assignment, not a permit list', () => {
    expect(only(action('User.create(params.require(:user).permit!)', 'params.permit!'), 'rb-mass-assignment').map((r) => r.start_line)).toEqual([3, 4]);
    expect(only(action('User.create(params.require(:user).permit(:name, :email))'), 'rb-mass-assignment')).toEqual([]);
  });

  it('html_safe and raw on params, not on constants', () => {
    const vuln = action('params[:bio].html_safe', 'raw params[:bio]', 'raw(cookies[:note])');
    expect(only(vuln, 'rb-html-safe').map((r) => [r.start_line, r.arg_kind])).toEqual([[3, 'source'], [4, 'source'], [5, 'source']]);
    expect(only(action('"<b>hi</b>".html_safe', 'raw "<br>"', 'h(params[:bio])'), 'rb-html-safe')).toEqual([]);
  });

  it('redirect_to params[…] and request values, not a route helper', () => {
    const vuln = action('redirect_to params[:return_to]', 'redirect_to request.referer');
    expect(only(vuln, 'rb-open-redirect').map((r) => [r.start_line, r.arg_kind])).toEqual([[3, 'source'], [4, 'source']]);
    expect(only(action('redirect_to root_path', 'redirect_to user_path(params[:id])', 'redirect_to "/home"'), 'rb-open-redirect')).toEqual([]);
  });

  it('send, public_send and constantize on params, not on symbols', () => {
    const vuln = action('@user.send(params[:method])', '@user.public_send(params[:attr])', 'params[:type].constantize');
    expect(only(vuln, 'rb-dynamic-dispatch').map((r) => r.start_line)).toEqual([3, 4, 5]);
    expect(only(action('@user.send(:name)', '"User".constantize', '@user.public_send(attr)'), 'rb-dynamic-dispatch')).toEqual([]);
  });

  it('render inline: and render file: with params, not a fixed template', () => {
    const vuln = action('render inline: params[:template]', 'render file: params[:page]', 'render :inline => params[:t]');
    expect(only(vuln, 'rb-render-dynamic').map((r) => r.start_line)).toEqual([3, 4, 5]);
    expect(only(action('render inline: "<p>ok</p>"', 'render file: "public/404.html"', 'render :show'), 'rb-render-dynamic')).toEqual([]);
  });

  it('YAML.load and Marshal.load of a value, not YAML.safe_load', () => {
    const text = action('YAML.load(data)', 'Psych.unsafe_load(data)', 'Marshal.load(cookies[:state])', 'YAML.safe_load(data)', 'JSON.parse(data)');
    expect(only(text, 'rb-yaml-load').map((r) => r.start_line)).toEqual([3, 4]);
    expect(only(text, 'rb-marshal-load').map((r) => [r.start_line, r.arg_kind])).toEqual([[5, 'source']]);
  });

  it('system, backticks and %x with interpolation, not an argument list', () => {
    const vuln = action('system("tar xzf #{name}")', '`ls #{dir}`', '%x(ping -c 1 #{host})', 'Open3.capture2("grep #{q} log.txt")');
    expect(only(vuln, 'rb-shell-interpolation').map((r) => [r.start_line, r.arg_kind])).toEqual([[3, 'interpolated'], [4, 'interpolated'], [5, 'interpolated'], [6, 'interpolated']]);
    expect(only(action('system("tar", "xzf", name)', '`uptime`', '%x(date)', 'system("ls -la")'), 'rb-shell-interpolation')).toEqual([]);
  });

  it('Kernel#open with a variable, not File.open or a constant path', () => {
    expect(only(action('open(params[:url])', 'Kernel.open(path)'), 'rb-kernel-open').map((r) => r.start_line)).toEqual([3, 4]);
    expect(only(action('File.open(path)', 'open("config/settings.yml")', 'URI.parse(url).open'), 'rb-kernel-open')).toEqual([]);
  });

  it('skip_before_action :verify_authenticity_token, not other callbacks', () => {
    const vuln = 'class ApiController < ApplicationController\n  skip_before_action :verify_authenticity_token\nend\n';
    expect(only(vuln, 'rb-csrf-disabled').map((r) => r.start_line)).toEqual([2]);
    const safe = 'class ApiController < ApplicationController\n  protect_from_forgery with: :exception\n  skip_before_action :authenticate_user!\nend\n';
    expect(only(safe, 'rb-csrf-disabled')).toEqual([]);
  });

  it('config.force_ssl = false, not true', () => {
    const text = 'Rails.application.configure do\n  config.force_ssl = false\n  config.force_ssl = true\nend\n';
    expect(rows(text, 'config/environments/production.rb').filter((r) => r.rule_id === 'rb-force-ssl-disabled').map((r) => r.start_line)).toEqual([2]);
  });
});

describe('Ruby request sources (AC2)', () => {
  it('names params, request and cookies as sources', () => {
    const patterns = catalogue().sources.flatMap((s) => s.patterns ?? []);
    expect(patterns).toEqual(expect.arrayContaining(['params', 'request', 'cookies']));
  });

  it('params, request.* and cookies are source evidence, also through a local or instance variable', () => {
    const text = action('next_url = params[:next]', 'redirect_to next_url', '@back = request.referer', 'redirect_to @back', 'redirect_to cookies[:last]', 'redirect_to params.fetch(:to)');
    expect(only(text, 'rb-open-redirect').map((r) => [r.start_line, r.arg_kind])).toEqual([[4, 'source'], [6, 'source'], [7, 'source'], [8, 'source']]);
  });

  it('a request value turned into a number is marked sanitised', () => {
    const r = only(action('User.where("id = #{params[:id].to_i}")'), 'rb-sql-interpolation');
    expect(r.map((x) => [x.arg_kind, x.sanitised])).toEqual([['source', 1]]);
  });
});

describe('every Ruby rule is complete (AC3)', () => {
  it('has a CWE, an OWASP category, both fixtures and a SOURCES.md row with its source and licence', () => {
    const doc = fs.readFileSync(SOURCES_MD, 'utf8');
    const c = catalogue();
    expect(c).toBeDefined();
    for (const r of c.rules) {
      expect(r.cwe.length, r.id).toBeGreaterThan(0);
      expect(r.owasp, r.id).toMatch(/^A(0[1-9]|10)$/);
      expect(fixtureFile(FIXTURES, 'ruby', r.id, 'vulnerable'), `${r.id} vulnerable`).not.toBeNull();
      expect(fixtureFile(FIXTURES, 'ruby', r.id, 'safe'), `${r.id} safe`).not.toBeNull();
      const row = doc.split('\n').find((l) => l.trimStart().startsWith('|') && l.includes(`\`${r.id}\``));
      expect(row, r.id).toBeDefined();
      expect(row, r.id).toContain(r.source);
      expect(row, r.id).toContain(r.licence);
    }
  });
});

describe('NFR-059 for Ruby (AC4)', () => {
  it('the fixture audit passes for the ruby catalogue', () => {
    const e = entry();
    expect(e).toBeDefined();
    const problems = auditRules({ entries: [e], grammars: defaultGrammars(), fixturesDir: FIXTURES, sourcesDoc: fs.readFileSync(SOURCES_MD, 'utf8') });
    expect(problems).toEqual([]);
  });
});
