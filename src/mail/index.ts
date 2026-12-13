import { config } from "../config";
import { sendMail, type MailMessage } from "./smtp";

/** Sends an email as the owner's Gmail, or null until MAIL_USER and MAIL_APP_PASSWORD are set in .env. */
export const mailer: ((m: MailMessage) => Promise<void>) | null =
  config.MAIL_USER && config.MAIL_APP_PASSWORD
    ? (m) => sendMail({ host: config.MAIL_HOST, port: config.MAIL_PORT, user: config.MAIL_USER!, password: config.MAIL_APP_PASSWORD! }, m)
    : null;
