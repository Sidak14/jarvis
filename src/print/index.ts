import { config } from "../config";
import { createPrintService } from "./service";

/** The printer, or null until PRINTER_HOST is set in .env. */
export const printService = config.PRINTER_HOST ? createPrintService({ host: config.PRINTER_HOST, log: (m) => console.log(`[print] ${m}`) }) : null;
