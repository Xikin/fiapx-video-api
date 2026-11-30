import type { Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import type { AvisoDeFalha, Notificador } from '../../domain/portas/notificador';

export interface ConfiguracaoSmtp {
  host: string;
  porta: number;
  usuario?: string;
  senha?: string;
  /** Verdadeiro em produção (ver EXIGIR_TLS em config/env.ts). */
  exigirTls: boolean;
}

/** Porta do SMTP com TLS desde a conexão (SMTPS); nas outras, o TLS vem do STARTTLS. */
const PORTA_SMTPS = 465;

/**
 * Opções do transporte do nodemailer. Sem `requireTLS`, o nodemailer só usa
 * STARTTLS se o servidor anunciar; quem estiver no meio do caminho apaga o
 * anúncio (STRIPTLS) e recebe a senha do SMTP e o e-mail do usuário às claras.
 * Com `requireTLS`, sem TLS a mensagem não sai (o erro é registrado pelo caso de uso).
 */
export function opcoesDoTransporteSmtp(config: ConfiguracaoSmtp): SMTPTransport.Options {
  const smtps = config.porta === PORTA_SMTPS;
  return {
    host: config.host,
    port: config.porta,
    secure: smtps,
    requireTLS: config.exigirTls && !smtps,
    // Certificado inválido derruba a conexão. É o padrão; fica explícito para
    // ninguém desligar por engano.
    tls: { rejectUnauthorized: true },
    auth: config.usuario ? { user: config.usuario, pass: config.senha } : undefined,
  };
}

export function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

export class EmailNotificador implements Notificador {
  constructor(
    private readonly transporte: Pick<Transporter, 'sendMail'>,
    private readonly remetente: string,
  ) {}

  async avisarFalha(aviso: AvisoDeFalha): Promise<void> {
    const nome = escaparHtml(aviso.nomeArquivo);
    await this.transporte.sendMail({
      from: this.remetente,
      to: aviso.destinatario,
      subject: `FIAP X: não conseguimos processar "${aviso.nomeArquivo}"`,
      text: `O processamento do vídeo "${aviso.nomeArquivo}" falhou.\nMotivo: ${aviso.motivo}\nVocê pode enviar o vídeo de novo.\nReferência: ${aviso.videoId}`,
      html: `<p>O processamento do vídeo <strong>${nome}</strong> falhou.</p>
<p>Motivo: ${escaparHtml(aviso.motivo)}</p>
<p>Você pode enviar o vídeo de novo.</p>
<p style="color:#666">Referência: ${escaparHtml(aviso.videoId)}</p>`,
    });
  }
}

/** Sem SMTP configurado, a falha fica só no status e no log. */
export const notificadorDesligado: Notificador = { avisarFalha: async () => {} };
