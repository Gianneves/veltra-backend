import {
  BeforeInsert,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { TrainingPlan } from './training-plan.entity';
import type {
  PlanCalibrationContent,
  PlanCalibrationStatus,
} from '../plan-calibration';

@Entity('plan_calibrations')
@Index('UQ_plan_calibrations_planId', ['planId'], { unique: true })
@Index('IDX_plan_calibrations_user_status', ['userId', 'status'])
export class PlanCalibration {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('uuid')
  userId!: string;

  @Column('uuid')
  planId!: string;

  @Column('varchar')
  weekStart!: string;

  @Column('varchar')
  status!: PlanCalibrationStatus;

  @Column({ type: 'jsonb', nullable: true })
  content?: PlanCalibrationContent | null;

  @Column({ type: 'varchar', nullable: true })
  inputHash?: string | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  generatedAt?: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  finalizedAt?: Date | null;

  @Column({ type: 'timestamp with time zone', nullable: true })
  decidedAt?: Date | null;

  @Column({ type: 'text', nullable: true })
  decisionReason?: string | null;

  @ManyToOne(() => TrainingPlan, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'planId' })
  plan?: TrainingPlan;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt?: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt?: Date;

  @BeforeInsert()
  generateId() {
    if (!this.id) this.id = uuidv7();
  }
}
