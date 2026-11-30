import { describe, expect, it, vi } from 'vitest';
import { RedisCache } from '../../src/infrastructure/cache/redis-cache';
import {
  EmailNotificador,
  escaparHtml,
  notificadorDesligado,
  opcoesDoTransporteSmtp,
} from '../../src/infrastructure/notificacao/email-notificador';
import { cacheDesligado } from '../../src/domain/portas/cache';
import { carregarEnv, lerTrustProxy } from '../../src/config/env';
import { LoggerEspiao } from '../support/fakes';

describe('RedisCache', () => {
  it('serializa, lê e remove', async () => {
    const armazenado = new Map<string, string>();
    const redis = {
      get: vi.fn(async (k: string) => armazenado.get(k) ?? null),
      set: vi.fn(async (k: string, v: string) => void armazenado.set(k, v)),
      del: vi.fn(async (k: string) => Number(armazenado.delete(k))),
    };
    const cache = new RedisCache(redis as never, new LoggerEspiao());

    await cache.definir('k', [{ a: 1 }], 30);
    expect(redis.set).toHaveBeenCalledWith('k', '[{"a":1}]', 'EX', 30);
    expect(await cache.obter('k')).toEqual([{ a: 1 }]);
    await cache.remover('k');
    expect(await cache.obter('k')).toBeNull();
  });

  it('Redis fora do ar não derruba a requisição', async () => {
    const quebrado = () => Promise.reject(new Error('ECONNREFUSED'));
    const logger = new LoggerEspiao();
    const cache = new RedisCache({ get: quebrado, set: quebrado, del: quebrado } as never, logger);

    expect(await cache.obter('k')).toBeNull();
    await expect(cache.definir('k', 1, 1)).resolves.toBeUndefined();
    await expect(cache.remover('k')).resolves.toBeUndefined();
    expect(logger.eventos('warn')).toEqual([
      'falha_integracao',
      'falha_integracao',
      'falha_integracao',
    ]);
  });

  it('cache desligado nunca guarda nada', async () => {
    await cacheDesligado.definir('k', 1, 1);
    await cacheDesligado.remover('k');
    expect(await cacheDesligado.obter('k')).toBeNull();
  });
});

describe('EmailNotificador', () => {
  it('escapa o nome do arquivo no HTML', async () => {
    const sendMail = vi.fn().mockResolvedValue({});
    await new EmailNotificador({ sendMail }, 'FIAP X <x@y>').avisarFalha({
      destinatario: 'ana@fiapx.dev',
      nomeArquivo: '<img onerror=alert(1)>.mp4',
      motivo: 'codec "raro"',
      videoId: 'v1',
    });
    const email = sendMail.mock.calls[0]![0];
    expect(email.to).toBe('ana@fiapx.dev');
    expect(email.html).not.toContain('<img');
    expect(email.html).toContain('&lt;img onerror=alert(1)&gt;.mp4');
    expect(email.html).toContain('codec &quot;raro&quot;');
  });

  it('escaparHtml cobre os cinco caracteres especiais', () => {
    expect(escaparHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#x27;');
  });

  it('notificador desligado não faz nada', async () => {
    await expect(
      notificadorDesligado.avisarFalha({
        destinatario: 'a',
        nomeArquivo: 'b',
        motivo: 'c',
        videoId: 'd',
      }),
    ).resolves.toBeUndefined();
  });
});

describe('opcoesDoTransporteSmtp', () => {
  const base = { host: 'smtp.exemplo', usuario: 'u', senha: 's' };

  it('em produção na 587 exige STARTTLS (impede o downgrade que expõe a senha)', () => {
    expect(opcoesDoTransporteSmtp({ ...base, porta: 587, exigirTls: true })).toMatchObject({
      secure: false,
      requireTLS: true,
      tls: { rejectUnauthorized: true },
    });
  });

  it('na 465 o TLS já vem da conexão', () => {
    expect(opcoesDoTransporteSmtp({ ...base, porta: 465, exigirTls: true })).toMatchObject({
      secure: true,
      requireTLS: false,
    });
  });

  it('no ambiente local (Mailpit sem TLS) não exige STARTTLS', () => {
    expect(opcoesDoTransporteSmtp({ ...base, porta: 1025, exigirTls: false })).toMatchObject({
      requireTLS: false,
    });
  });

  it('sem usuário, não manda autenticação', () => {
    expect(opcoesDoTransporteSmtp({ host: 'h', porta: 587, exigirTls: true }).auth).toBeUndefined();
  });
});

describe('carregarEnv', () => {
  const minimo = {
    DATABASE_URL: 'postgresql://x',
    JWT_SECRET: 'a'.repeat(32),
    S3_BUCKET: 'videos',
  };

  it('aplica os padrões', () => {
    const env = carregarEnv(minimo);
    expect(env).toMatchObject({
      PORT: 3000,
      S3_FORCE_PATH_STYLE: false,
      VIDEO_TAMANHO_MAXIMO_MB: 500,
    });
  });

  /** Produção mínima que já cumpre as regras de TLS. */
  const producao = {
    ...minimo,
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://x@db/fiapx?sslmode=require',
  };

  it('Swagger ligado fora de produção e desligado em produção, salvo pedido explícito', () => {
    expect(carregarEnv(minimo).SWAGGER_ENABLED).toBe(true);
    expect(carregarEnv(producao).SWAGGER_ENABLED).toBe(false);
    expect(carregarEnv({ ...producao, SWAGGER_ENABLED: 'true' }).SWAGGER_ENABLED).toBe(true);
  });

  describe('TLS obrigatório em produção', () => {
    it('aceita produção com todas as conexões em TLS e marca EXIGIR_TLS', () => {
      const env = carregarEnv({
        ...producao,
        RABBITMQ_URL: 'amqps://u:p@mq:5671',
        REDIS_URL: 'rediss://cache:6380',
        S3_ENDPOINT: 'https://s3.interno',
        S3_ENDPOINT_PUBLICO: 'https://s3.publico',
      });
      expect(env.EXIGIR_TLS).toBe(true);
    });

    it.each([
      ['RABBITMQ_URL', { RABBITMQ_URL: 'amqp://u:p@mq:5672' }],
      ['REDIS_URL', { REDIS_URL: 'redis://cache:6379' }],
      ['S3_ENDPOINT', { S3_ENDPOINT: 'http://s3.interno' }],
      ['S3_ENDPOINT_PUBLICO', { S3_ENDPOINT_PUBLICO: 'http://s3.publico' }],
      ['DATABASE_URL', { DATABASE_URL: 'postgresql://x@db/fiapx' }],
      ['DATABASE_URL', { DATABASE_URL: 'postgresql://x@db/fiapx?sslmode=prefer' }],
    ])('recusa %s sem TLS, com orientação e sem mostrar o valor', (variavel, valores) => {
      const erro = (() => {
        try {
          carregarEnv({ ...producao, ...valores });
        } catch (e) {
          return (e as Error).message;
        }
        return '';
      })();
      expect(erro).toContain(`${variavel} (em produção use`);
      // A senha da URL nunca aparece na mensagem.
      expect(erro).not.toContain('u:p@');
    });

    it('PERMITIR_CONEXAO_SEM_TLS libera o ambiente local e desliga EXIGIR_TLS', () => {
      const env = carregarEnv({
        ...minimo,
        NODE_ENV: 'production',
        PERMITIR_CONEXAO_SEM_TLS: 'true',
        RABBITMQ_URL: 'amqp://u:p@mq:5672',
      });
      expect(env.EXIGIR_TLS).toBe(false);
    });

    it('fora de produção não exige TLS', () => {
      expect(carregarEnv({ ...minimo, REDIS_URL: 'redis://cache:6379' }).EXIGIR_TLS).toBe(false);
    });
  });

  it.each([
    ['', false],
    ['false', false],
    ['true', true],
    ['1', 1],
    ['10.0.0.0/8, 172.16.0.0/12', ['10.0.0.0/8', '172.16.0.0/12']],
  ])('TRUST_PROXY=%j vira %j', (valor, esperado) => {
    expect(lerTrustProxy(valor)).toEqual(esperado);
  });

  it('falha listando só os nomes das variáveis, sem os valores', () => {
    expect(() => carregarEnv({ ...minimo, JWT_SECRET: 'curto' })).toThrow(
      'Variáveis de ambiente inválidas: JWT_SECRET',
    );
  });
});
