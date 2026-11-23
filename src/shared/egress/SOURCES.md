# Egress catalogue sources

Original capability classifications for EGRS-001, based on epic 35 section 3 and the API documentation below. No third-party rule code is copied. Every entry carries a source URL from this index. Version 1, 2026-11-23.

`initPhonesHome` is the epic-required conservative package signal, not proof that importing or initializing every configuration sends data. Consent, disabled transports, lazy initialization and explicit update checks can prevent traffic. Consumers must label installed-only evidence as possible. UUID is identity evidence only when the caller supplies `persisted: true`; generating a UUID alone is not an identity read.

## Matching contract

The matcher accepts raw_call columns and an explicit context: language, binding `{module, imported?}`, shadowed, arguments `[{kind: "literal", value}]`, and persisted. Binding is resolved import/type evidence, not receiver text guessing. Member imports use qualified modules (`electron.net`, `electron.shell`, `electron.autoUpdater`); instance methods use their resolved type (`java.net.URL`, `net/http.Client`, etc.). Node `node:` prefixes are normalized. Browser globals require no conflicting binding or shadowing. Identity property reads may be represented in the same callee/receiver shape. Unknown bindings deliberately remain unmatched.

`sanitiseUrl` returns `{url, scheme, host, port, path, local}` or null. WHATWG normalization applies to hosts and paths; explicitly written default ports are retained. Userinfo, queries and fragments never appear in output.

## Per-entry provenance

### csharp

- `cs-http`: https://learn.microsoft.com/en-us/dotnet/api/system.net.http.httpclient
- `cs-web`: https://learn.microsoft.com/en-us/dotnet/api/system.net.webclient
- `cs-tcp`: https://learn.microsoft.com/en-us/dotnet/api/system.net.sockets.tcpclient
- `cs-identity`: https://learn.microsoft.com/en-us/dotnet/api/system.environment

### go

- `go-http`: https://pkg.go.dev/net/http
- `go-http-client`: https://pkg.go.dev/net/http#Client
- `go-net`: https://pkg.go.dev/net
- `go-smtp`: https://pkg.go.dev/net/smtp
- `go-host`: https://pkg.go.dev/os
- `go-user`: https://pkg.go.dev/os/user

### java

- `java-http`: https://docs.oracle.com/en/java/javase/21/docs/api/java.net.http/java/net/http/HttpClient.html
- `java-url`: https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/URL.html
- `java-socket`: https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/Socket.html
- `java-host`: https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/net/InetAddress.html

### javascript

- `js-fetch`: https://developer.mozilla.org/en-US/docs/Web/API/fetch
- `js-XMLHttpRequest`: https://developer.mozilla.org/en-US/docs/Web/API/XMLHttpRequest
- `js-WebSocket`: https://developer.mozilla.org/en-US/docs/Web/API/WebSocket
- `js-EventSource`: https://developer.mozilla.org/en-US/docs/Web/API/EventSource
- `js-beacon`: https://developer.mozilla.org/en-US/docs/Web/API/Navigator/sendBeacon
- `js-http`: https://nodejs.org/api/http.html
- `js-net`: https://nodejs.org/api/net.html
- `js-tls`: https://nodejs.org/api/tls.html
- `js-dgram`: https://nodejs.org/api/dgram.html
- `js-dgram-socket`: https://nodejs.org/api/dgram.html
- `js-dns`: https://nodejs.org/api/dns.html
- `js-exec`: https://nodejs.org/api/child_process.html
- `electron-net`: https://www.electronjs.org/docs/latest/api/net
- `electron-browser`: https://www.electronjs.org/docs/latest/api/shell
- `electron-update`: https://www.electronjs.org/docs/latest/api/auto-updater
- `js-os`: https://nodejs.org/api/os.html
- `js-machine-id`: https://github.com/automation-stack/node-machine-id
- `js-user-agent`: https://developer.mozilla.org/en-US/docs/Web/API/Navigator
- `js-persisted-uuid`: https://github.com/uuidjs/uuid

### packages

- `axios`: https://axios-http.com/docs/intro
- `got`: https://github.com/sindresorhus/got
- `node-fetch`: https://github.com/node-fetch/node-fetch
- `undici`: https://undici.nodejs.org/
- `requests`: https://requests.readthedocs.io/
- `httpx`: https://www.python-httpx.org/
- `aiohttp`: https://docs.aiohttp.org/
- `com.squareup.okhttp3:okhttp`: https://square.github.io/okhttp/
- `okhttp`: https://square.github.io/okhttp/
- `reqwest`: https://docs.rs/reqwest/
- `faraday`: https://lostisland.github.io/faraday/
- `httparty`: https://github.com/jnunemaker/httparty
- `pg`: https://www.postgresql.org/docs/current/client-interfaces.html
- `psycopg`: https://www.postgresql.org/docs/current/client-interfaces.html
- `psycopg2`: https://www.postgresql.org/docs/current/client-interfaces.html
- `psycopg2-binary`: https://www.postgresql.org/docs/current/client-interfaces.html
- `org.postgresql:postgresql`: https://www.postgresql.org/docs/current/client-interfaces.html
- `Npgsql`: https://www.postgresql.org/docs/current/client-interfaces.html
- `tokio-postgres`: https://www.postgresql.org/docs/current/client-interfaces.html
- `mysql`: https://dev.mysql.com/doc/connectors/en/
- `mysql2`: https://dev.mysql.com/doc/connectors/en/
- `mysql-connector-python`: https://dev.mysql.com/doc/connectors/en/
- `MySqlConnector`: https://dev.mysql.com/doc/connectors/en/
- `mongodb`: https://www.mongodb.com/docs/drivers/
- `mongoose`: https://www.mongodb.com/docs/drivers/
- `pymongo`: https://www.mongodb.com/docs/drivers/
- `MongoDB.Driver`: https://www.mongodb.com/docs/drivers/
- `redis`: https://redis.io/docs/latest/develop/clients/
- `ioredis`: https://redis.io/docs/latest/develop/clients/
- `StackExchange.Redis`: https://redis.io/docs/latest/develop/clients/
- `amqplib`: https://www.rabbitmq.com/client-libraries
- `pika`: https://www.rabbitmq.com/client-libraries
- `RabbitMQ.Client`: https://www.rabbitmq.com/client-libraries
- `kafkajs`: https://kafka.apache.org/documentation/
- `kafka-python`: https://kafka.apache.org/documentation/
- `confluent-kafka`: https://kafka.apache.org/documentation/
- `org.apache.kafka:kafka-clients`: https://kafka.apache.org/documentation/
- `bull`: https://docs.bullmq.io/
- `bullmq`: https://docs.bullmq.io/
- `aws-sdk`: https://aws.amazon.com/developer/tools/
- `@aws-sdk/*`: https://aws.amazon.com/developer/tools/
- `boto3`: https://aws.amazon.com/developer/tools/
- `botocore`: https://aws.amazon.com/developer/tools/
- `software.amazon.awssdk:s3`: https://aws.amazon.com/developer/tools/
- `@azure/*`: https://learn.microsoft.com/en-us/azure/developer/
- `azure-core`: https://learn.microsoft.com/en-us/azure/developer/
- `azure-identity`: https://learn.microsoft.com/en-us/azure/developer/
- `Azure.Identity`: https://learn.microsoft.com/en-us/azure/developer/
- `@google-cloud/*`: https://cloud.google.com/apis/docs/cloud-client-libraries
- `google-cloud-storage`: https://cloud.google.com/apis/docs/cloud-client-libraries
- `google-cloud-bigquery`: https://cloud.google.com/apis/docs/cloud-client-libraries
- `googleapis`: https://cloud.google.com/apis/docs/cloud-client-libraries
- `openai`: https://github.com/openai/openai-node
- `@anthropic-ai/sdk`: https://github.com/anthropics/anthropic-sdk-typescript
- `anthropic`: https://github.com/anthropics/anthropic-sdk-typescript
- `@google/generative-ai`: https://ai.google.dev/gemini-api/docs/libraries
- `@google/genai`: https://ai.google.dev/gemini-api/docs/libraries
- `google-genai`: https://ai.google.dev/gemini-api/docs/libraries
- `cohere-ai`: https://docs.cohere.com/docs/libraries
- `cohere`: https://docs.cohere.com/docs/libraries
- `@huggingface/inference`: https://huggingface.co/docs/huggingface.js/inference/README
- `huggingface-hub`: https://huggingface.co/docs/huggingface.js/inference/README
- `stripe`: https://docs.stripe.com/sdks
- `nodemailer`: https://nodemailer.com/
- `@sendgrid/mail`: https://www.twilio.com/docs/sendgrid
- `sendgrid`: https://www.twilio.com/docs/sendgrid
- `@sentry/*`: https://docs.sentry.io/platforms/
- `sentry-sdk`: https://docs.sentry.io/platforms/
- `@segment/*`: https://segment.com/docs/connections/sources/catalog/libraries/
- `analytics-node`: https://segment.com/docs/connections/sources/catalog/libraries/
- `analytics-python`: https://segment.com/docs/connections/sources/catalog/libraries/
- `posthog-js`: https://posthog.com/docs/libraries
- `posthog-node`: https://posthog.com/docs/libraries
- `posthog`: https://posthog.com/docs/libraries
- `mixpanel`: https://docs.mixpanel.com/docs/tracking-methods/sdks
- `mixpanel-browser`: https://docs.mixpanel.com/docs/tracking-methods/sdks
- `@datadog/*`: https://docs.datadoghq.com/tracing/trace_collection/
- `dd-trace`: https://docs.datadoghq.com/tracing/trace_collection/
- `datadog`: https://docs.datadoghq.com/tracing/trace_collection/
- `newrelic`: https://docs.newrelic.com/docs/apm/agents/
- `@newrelic/*`: https://docs.newrelic.com/docs/apm/agents/
- `@bugsnag/*`: https://docs.bugsnag.com/platforms/
- `bugsnag`: https://docs.bugsnag.com/platforms/
- `electron-updater`: https://www.electron.build/auto-update.html
- `react-ga`: https://developers.google.com/analytics/devguides/collection
- `react-ga4`: https://developers.google.com/analytics/devguides/collection
- `universal-analytics`: https://developers.google.com/analytics/devguides/collection
- `analytics.js`: https://developers.google.com/analytics/devguides/collection
- `gtag.js`: https://developers.google.com/analytics/devguides/collection
- `vue-gtag`: https://developers.google.com/analytics/devguides/collection
- `@analytics/google-analytics`: https://developers.google.com/analytics/devguides/collection

### python

- `py-urllib`: https://docs.python.org/3/library/urllib.request.html
- `py-http`: https://docs.python.org/3/library/http.client.html
- `py-socket`: https://docs.python.org/3/library/socket.html
- `py-dns`: https://docs.python.org/3/library/socket.html
- `py-smtp`: https://docs.python.org/3/library/smtplib.html
- `py-host`: https://docs.python.org/3/library/platform.html
- `py-user`: https://docs.python.org/3/library/getpass.html
- `py-home`: https://docs.python.org/3/library/os.path.html
- `py-mac`: https://docs.python.org/3/library/uuid.html

### rust

- `rs-tcp`: https://doc.rust-lang.org/std/net/struct.TcpStream.html
- `rs-udp`: https://doc.rust-lang.org/std/net/struct.UdpSocket.html
- `rs-dns`: https://doc.rust-lang.org/std/net/trait.ToSocketAddrs.html

