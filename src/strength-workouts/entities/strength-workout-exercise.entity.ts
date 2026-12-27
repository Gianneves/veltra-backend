import {
  BeforeInsert,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { v7 as uuidv7 } from 'uuid';
import { StrengthWorkout } from './strength-workout.entity';

@Entity('strength_workout_exercises')
@Index('IDX_strength_workout_exercises_workout', ['workoutId'])
@Index('IDX_strength_workout_exercises_name', ['name'])
export class StrengthWorkoutExercise {
  @PrimaryColumn('uuid')
  id!: string;

  @Column('uuid')
  workoutId!: string;

  @Column({ type: 'int' })
  position!: number;

  @Column({ type: 'varchar' })
  name!: string;

  @Column({ type: 'int' })
  sets!: number;

  @Column({ type: 'int' })
  reps!: number;

  @Column({ type: 'double precision' })
  loadKg!: number;

  @ManyToOne(() => StrengthWorkout, (workout) => workout.exercises, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'workoutId' })
  workout?: StrengthWorkout;

  @BeforeInsert()
  generateId() {
    if (!this.id) this.id = uuidv7();
  }
}
