// Job and message consumer entry points (FLOW-008, epic 27 FR-171).
// parseSource returns `entryPoints` { kind, rule, label, handlerSymbolIndex,
// handlerText, line } for scheduled jobs (kind `job`) and message consumers
// (kind `message`):
//   Spring     @Scheduled (job), @KafkaListener / @RabbitListener / @JmsListener (message)
//   Celery     @app.task / @shared_task (job)
//   NestJS     @Cron / @Interval (job), @MessagePattern / @EventPattern (message)
//   BullMQ     new Worker(queueName, processor) (message, labelled with the queue)
//   .NET       BackgroundService.ExecuteAsync / IHostedService.StartAsync (job)
// Each framework has positive and negative fixtures.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['java', 'python', 'typescript', 'javascript', 'c_sharp'] });
});

const parse = (language, text, paths = []) => {
  const r = parseSource({ language, text, paths, grammars, quality: false });
  expect(r.status, r.error).toBe('parsed');
  return r;
};

/** Entry points as [kind, rule, label, handler qualified name | null, handlerText, line]. */
const rows = ({ entryPoints, symbols }) =>
  entryPoints.map((e) => [
    e.kind,
    e.rule,
    e.label,
    e.handlerSymbolIndex === null ? null : symbols[e.handlerSymbolIndex].qualifiedName,
    e.handlerText,
    e.line,
  ]);

const lines = (...l) => `${l.join('\n')}\n`;

describe('extractor version', () => {
  it('is bumped for job and message entry points (13 = FLOW-008)', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(13);
  });
});

describe('Spring: @Scheduled jobs and @KafkaListener / @RabbitListener / @JmsListener consumers', () => {
  const SPRING = lines(
    'package app;',
    '',
    'import org.springframework.scheduling.annotation.Scheduled;',
    'import org.springframework.kafka.annotation.KafkaListener;',
    'import org.springframework.amqp.rabbit.annotation.RabbitListener;',
    'import org.springframework.jms.annotation.JmsListener;',
    '',
    'public class Jobs {',
    '    @Scheduled(cron = "0 0 * * * *")',
    '    public void nightly() { report(); }',
    '',
    '    @KafkaListener(topics = {"orders", "payments"}, groupId = "g")',
    '    public void onOrder(String msg) {}',
    '',
    '    @RabbitListener(queues = "mail")',
    '    public void onMail(String msg) {}',
    '',
    '    @JmsListener(destination = "inbox")',
    '    public void onInbox(String msg) {}',
    '',
    '    @KafkaListener(topics = TOPIC)',
    '    public void onConstant(String msg) {}',
    '',
    '    void report() {}',
    '}',
  );

  it('detects each annotated method with its kind, destination label and handler', () => {
    expect(rows(parse('java', SPRING, ['src/main/java/app/Jobs.java']))).toEqual([
      ['job', 'spring_scheduled', 'Jobs.nightly', 'Jobs.nightly', 'Jobs.nightly', 9],
      ['message', 'spring_kafka_listener', 'kafka: orders, payments', 'Jobs.onOrder', 'Jobs.onOrder', 12],
      ['message', 'spring_rabbit_listener', 'rabbit: mail', 'Jobs.onMail', 'Jobs.onMail', 15],
      ['message', 'spring_jms_listener', 'jms: inbox', 'Jobs.onInbox', 'Jobs.onInbox', 18],
      ['message', 'spring_kafka_listener', 'kafka: Jobs.onConstant', 'Jobs.onConstant', 'Jobs.onConstant', 21],
    ]);
  });

  it('ignores the annotations in a file that does not import Spring, and other annotations', () => {
    const text = lines(
      'package app;',
      '',
      'import com.example.Scheduled;',
      '',
      'public class Jobs {',
      '    @Scheduled(cron = "0 0 * * * *")',
      '    public void nightly() {}',
      '    @KafkaListener(topics = "orders")',
      '    public void onOrder(String m) {}',
      '}',
    );
    expect(parse('java', text, ['Jobs.java']).entryPoints).toEqual([]);
    const other = lines(
      'import org.springframework.stereotype.Service;',
      '@Service',
      'public class S {',
      '    @Override',
      '    public void run() {}',
      '}',
    );
    expect(parse('java', other, ['S.java']).entryPoints).toEqual([]);
  });
});

describe('Celery: @app.task / @shared_task', () => {
  it('detects @shared_task and @app.task (with or without arguments) as jobs', () => {
    const text = lines(
      'from celery import Celery, shared_task',
      '',
      "app = Celery('proj')",
      '',
      '@shared_task',
      'def cleanup():',
      '    purge()',
      '',
      '@app.task(bind=True)',
      'def send_mail(self, to):',
      '    pass',
      '',
      '@app.task',
      'def ping():',
      '    pass',
      '',
      'def purge():',
      '    pass',
    );
    expect(rows(parse('python', text, ['proj/tasks.py']))).toEqual([
      ['job', 'celery_task', 'cleanup', 'cleanup', 'cleanup', 5],
      ['job', 'celery_task', 'send_mail', 'send_mail', 'send_mail', 9],
      ['job', 'celery_task', 'ping', 'ping', 'ping', 13],
    ]);
  });

  it('detects @app.task when app is imported from the project celery module', () => {
    const text = lines('from .celery import app', '', '@app.task', 'def work():', '    pass');
    expect(rows(parse('python', text, ['proj/tasks.py']))).toEqual([['job', 'celery_task', 'work', 'work', 'work', 3]]);
  });

  it('ignores task decorators that are not Celery', () => {
    const invoke = lines('from invoke import task', '', '@task', 'def build(c):', '    pass');
    expect(parse('python', invoke, ['tasks.py']).entryPoints).toEqual([]);
    const other = lines('from flask import Flask', "app = Flask('x')", '', '@app.task', 'def work():', '    pass', '', '@shared_task', 'def other():', '    pass');
    expect(parse('python', other, ['app.py']).entryPoints).toEqual([]);
    const plain = lines('import celery', '', '@app.route', 'def r():', '    pass');
    expect(parse('python', plain, ['a.py']).entryPoints).toEqual([]);
  });
});

describe('NestJS: @Cron / @Interval jobs and @MessagePattern / @EventPattern consumers', () => {
  it('detects scheduled methods and microservice handlers', () => {
    const text = lines(
      "import { Injectable, Controller } from '@nestjs/common';",
      "import { Cron, Interval, CronExpression } from '@nestjs/schedule';",
      "import { MessagePattern, EventPattern } from '@nestjs/microservices';",
      '',
      '@Injectable()',
      'export class Tasks {',
      '  @Cron(CronExpression.EVERY_HOUR)',
      '  hourly() {}',
      '',
      '  @Interval(10000)',
      '  poll() {}',
      '}',
      '',
      '@Controller()',
      'export class Math {',
      "  @MessagePattern({ cmd: 'sum' })",
      '  sum(data: number[]) { return 0; }',
      '',
      "  @EventPattern('user_created')",
      '  async onUser(data: unknown) {}',
      '}',
    );
    expect(rows(parse('typescript', text, ['src/tasks.ts']))).toEqual([
      ['job', 'nestjs_cron', 'Tasks.hourly', 'Tasks.hourly', 'Tasks.hourly', 7],
      ['job', 'nestjs_interval', 'Tasks.poll', 'Tasks.poll', 'Tasks.poll', 10],
      ['message', 'nestjs_message_pattern', "{ cmd: 'sum' }", 'Math.sum', 'Math.sum', 16],
      ['message', 'nestjs_event_pattern', 'user_created', 'Math.onUser', 'Math.onUser', 19],
    ]);
  });

  it('ignores the decorators when the file does not import the Nest package', () => {
    const text = lines(
      "import { Cron, MessagePattern } from './my-decorators';",
      'export class Tasks {',
      "  @Cron('* * * * *')",
      '  hourly() {}',
      "  @MessagePattern('x')",
      '  x() {}',
      '}',
    );
    expect(parse('typescript', text, ['src/tasks.ts']).entryPoints).toEqual([]);
    const httpOnly = lines("import { Controller, Get } from '@nestjs/common';", '@Controller()', 'export class A {', '  @Get()', '  a() {}', '}');
    expect(parse('typescript', httpOnly, ['src/a.ts']).entryPoints).toEqual([]);
  });
});

describe('BullMQ: new Worker(queueName, processor)', () => {
  it('detects workers labelled with the queue name, resolving a named processor', () => {
    const text = lines(
      "import { Worker } from 'bullmq';",
      '',
      'async function processEmail(job) {',
      '  await send(job.data);',
      '}',
      '',
      "const w1 = new Worker('emails', processEmail, { connection });",
      'const w2 = new Worker(QUEUE, async (job) => { await run(job); });',
    );
    expect(rows(parse('javascript', text, ['src/workers.js']))).toEqual([
      ['message', 'bullmq_worker', 'emails', 'processEmail', 'processEmail', 7],
      ['message', 'bullmq_worker', 'QUEUE', null, 'async (job) => { await run(job); }', 8],
    ]);
  });

  it('detects workers in TypeScript (require and namespace forms)', () => {
    const text = lines("import * as bullmq from 'bullmq';", '', "new bullmq.Worker(`reports`, './processor.js');");
    expect(rows(parse('typescript', text, ['src/w.ts']))).toEqual([['message', 'bullmq_worker', 'reports', null, "'./processor.js'", 3]]);
  });

  it('ignores Worker constructors without a bullmq import (worker_threads, web workers)', () => {
    const threads = lines("const { Worker } = require('node:worker_threads');", "new Worker('./task.js', { workerData: 1 });");
    expect(parse('javascript', threads, ['src/a.js']).entryPoints).toEqual([]);
    const web = lines("const w = new Worker(new URL('./w.js', import.meta.url));");
    expect(parse('typescript', web, ['src/b.ts']).entryPoints).toEqual([]);
  });
});

describe('.NET: BackgroundService.ExecuteAsync and IHostedService.StartAsync', () => {
  it('detects background services and hosted services as jobs', () => {
    const text = lines(
      'using Microsoft.Extensions.Hosting;',
      '',
      'namespace App.Workers',
      '{',
      '    public sealed class Mailer : BackgroundService',
      '    {',
      '        protected override async Task ExecuteAsync(CancellationToken ct)',
      '        {',
      '            await Send(ct);',
      '        }',
      '        Task Send(CancellationToken ct) => Task.CompletedTask;',
      '    }',
      '',
      '    public class Warmup : IHostedService, IDisposable',
      '    {',
      '        public Task StartAsync(CancellationToken ct) => Task.CompletedTask;',
      '        public Task StopAsync(CancellationToken ct) => Task.CompletedTask;',
      '        public void Dispose() {}',
      '    }',
      '}',
    );
    expect(rows(parse('c_sharp', text, ['src/Workers.cs']))).toEqual([
      ['job', 'dotnet_background_service', 'App.Workers.Mailer.ExecuteAsync', 'App.Workers.Mailer.ExecuteAsync', 'App.Workers.Mailer.ExecuteAsync', 7],
      ['job', 'dotnet_hosted_service', 'App.Workers.Warmup.StartAsync', 'App.Workers.Warmup.StartAsync', 'App.Workers.Warmup.StartAsync', 16],
    ]);
  });

  it('accepts qualified base names', () => {
    const text = lines(
      'class Q : Microsoft.Extensions.Hosting.BackgroundService',
      '{',
      '    protected override Task ExecuteAsync(System.Threading.CancellationToken ct) => Task.CompletedTask;',
      '}',
    );
    expect(rows(parse('c_sharp', text, ['Q.cs']))).toEqual([['job', 'dotnet_background_service', 'Q.ExecuteAsync', 'Q.ExecuteAsync', 'Q.ExecuteAsync', 3]]);
  });

  it('ignores other classes, and ExecuteAsync / StartAsync outside a hosted service', () => {
    const text = lines(
      'class Runner : IRunner',
      '{',
      '    public Task StartAsync(CancellationToken ct) => Task.CompletedTask;',
      '    protected Task ExecuteAsync(CancellationToken ct) => Task.CompletedTask;',
      '}',
      'abstract class Base : BackgroundService',
      '{',
      '}',
    );
    expect(parse('c_sharp', text, ['R.cs']).entryPoints).toEqual([]);
  });
});
