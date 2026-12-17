import type { Millimes } from './money.js';
import type { Role } from './permissions.js';

export const LEAVE_KINDS = ['conge', 'maladie', 'absence'] as const;
export type LeaveKind = (typeof LEAVE_KINDS)[number];
export const LEAVE_LABELS: Record<LeaveKind, string> = { conge: 'Congé', maladie: 'Maladie', absence: 'Absence' };

/** Pointage du jour : aucune donnée personnelle (salaire, téléphone), visible par tous les comptes. */
export interface BoardEmployee {
  id: number;
  name: string;
  position: string | null;
  hasPin: boolean;
  /** Arrivée pointée, départ pas encore pointé. */
  openSince: string | null;
  /** Dernière arrivée dont le départ a été oublié et reste à corriger. */
  forgottenSince: string | null;
  todayMinutes: number;
  leave: LeaveKind | null;
}

/** Compte de l'application proposé dans la fiche employé. */
export interface HrAccount {
  id: number;
  displayName: string;
  username: string;
  role: Role;
  /** Fiche déjà rattachée à ce compte. */
  employeeId: number | null;
}

export interface Employee {
  id: number;
  /** Compte rattaché ; null : personne sans compte. */
  userId: number | null;
  username: string | null;
  name: string;
  position: string | null;
  phone: string | null;
  /** AAAA-MM-JJ */
  hiredOn: string | null;
  payType: 'heure' | 'mois';
  payRate: Millimes | null;
  hasPin: boolean;
  active: boolean;
  note: string | null;
}

export interface TimeEntry {
  id: number;
  employeeId: number;
  employeeName: string;
  clockIn: string;
  clockOut: string | null;
  forgotten: boolean;
  /** Saisi ou modifié par un responsable. */
  corrected: boolean;
  minutes: number;
  note: string | null;
  userName: string | null;
}

export interface Leave {
  id: number;
  employeeId: number;
  employeeName: string;
  kind: LeaveKind;
  fromDay: string;
  toDay: string;
  note: string | null;
}

export interface MonthRow {
  employeeId: number;
  name: string;
  position: string | null;
  daysWorked: number;
  minutes: number;
  /** Jours calendaires dans le mois. */
  leaveDays: Record<LeaveKind, number>;
  /** Départs oubliés à corriger (heures non comptées). */
  toFix: number;
  payType: 'heure' | 'mois';
  payRate: Millimes | null;
  /** À l'heure : heures × taux. Au mois : salaire de base. null si aucun taux n'est saisi. */
  estimate: Millimes | null;
}

/** 455 → "7 h 35" */
export function formatMinutes(m: number): string {
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}
