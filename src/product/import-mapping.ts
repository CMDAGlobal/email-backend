import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { readCsv, detectDelimiter } from './csv';

export const importMapping = z.object({
 email: z.string().max(200).optional(),
 firstName: z.string().max(200).optional(),
 lastName: z.string().max(200).optional(),
 fullName: z.string().max(200).optional(),
 phone: z.string().max(200).optional(),
 status: z.string().max(200).optional(),
 tags: z.string().max(200).optional(),
 score: z.string().max(200).optional(),
});
export type ImportMapping = z.infer<typeof importMapping>;

export function inspectImport(csv: string) {
 const rows = readCsv(csv, false);
 if (!rows.length) throw new BadRequestException('Include at least one contact row');
 const columns = Object.keys(rows[0]);
 const delimiter = detectDelimiter(csv);

 const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
 const cleanedCols = columns.map(c => ({ raw: c, clean: clean(c) }));

 const find = (candidates: string[], exactOnly = false): string => {
  for (const cand of candidates) {
   const exact = cleanedCols.find(c => c.clean === cand);
   if (exact) return exact.raw;
  }
  if (!exactOnly) {
   for (const cand of candidates) {
    const partial = cleanedCols.find(c => c.clean.includes(cand));
    if (partial) return partial.raw;
   }
  }
  return '';
 };

 const emailCol = find(['email', 'emailaddress', 'emailid', 'mail', 'primaryemail', 'contactemail']);
 const firstNameCol = find(['firstname', 'fname', 'givenname', 'forename']);
 const lastNameCol = find(['lastname', 'lname', 'surname', 'familyname']);
 const fullNameCol = find(['fullname', 'membername', 'contactname', 'personname', 'doctorname', 'studentname', 'name'], true)
  || find(['name']);
 const phoneCol = find(['phone', 'phonenumber', 'mobile', 'cell', 'whatsapp', 'telephone', 'tel']);
 const statusCol = find(['status', 'subscriptionstatus', 'unsubscribed', 'optout', 'donotcontact', 'active']);
 const tagsCol = find(['tags', 'tag', 'group', 'groups', 'category', 'categories', 'chapter', 'cadre']);
 const scoreCol = find(['score', 'leadscore', 'points', 'rating']);

 return {
  delimiter: delimiter === '\t' ? 'Tab (TSV)' : delimiter === ';' ? 'Semicolon (;)' : 'Comma (,)',
  columns,
  suggested: {
   email: emailCol,
   firstName: firstNameCol || (!lastNameCol && fullNameCol ? fullNameCol : ''),
   lastName: lastNameCol,
   fullName: fullNameCol,
   phone: phoneCol,
   status: statusCol,
   tags: tagsCol,
   score: scoreCol,
  },
  sample: rows.slice(0, 5),
  total: rows.length,
 };
}

export const importBody = z.object({
 csv: z.string().max(1500000),
 consentSource: z.string().trim().min(1).max(200),
 listId: z.uuid().optional(),
 dryRun: z.boolean().default(true),
 mapping: importMapping.optional(),
 restoreArchived: z.boolean().default(false),
 triggerWorkflows: z.boolean().default(false),
 autoSubscribe: z.boolean().default(true),
});
