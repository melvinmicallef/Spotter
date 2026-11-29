import { useEffect, useMemo, useRef, useState } from 'react';

import type {
  DayOfWeek,
  Exercise,
  Workout,
  WorkoutExercise,
  WorkoutSet,
  WorkoutTemplate,
} from '@spotter/shared';

import { weekdayName, WEEKDAYS } from '../../shared/weekdays.js';
import {
  convertDistance,
  convertWeight,
} from '../settings/measurement-system.js';
import type {
  DistanceUnit,
  WeightUnit,
} from '../settings/measurement-system.js';
import { activePlanDays } from '../templates/active-duration.js';
import {
  hasPartiallyFilledStrengthSet,
  isStrengthSetPartiallyEntered,
} from './workout.js';
import { ExerciseDetailsModal } from '../catalogue/CatalogueView.js';
import { ConfirmDialog } from '../../components/ConfirmDialog.js';
import { ExercisePicker } from '../catalogue/ExercisePicker.js';
import { ExercisePreview } from '../../components/ExercisePreview.js';
import { exerciseMuscleSummary } from '../../shared/exercise-muscles.js';
import {
  durationPart,
  MAX_DURATION_SECONDS,
  MAX_WORKOUT_EXERCISES,
  MAX_WORKOUT_SETS,
} from './limits.js';

interface WorkoutViewProps {
  workout?: Workout;
  previousWorkouts: Workout[];
  exercises: Exercise[];
  activeTemplate?: WorkoutTemplate;
  today: DayOfWeek;
  selectedDay: DayOfWeek;
  completedDays: DayOfWeek[];
  weekProgressReady: boolean;
  canStart?: boolean;
  weightUnit: WeightUnit;
  distanceUnit: DistanceUnit;
  onStart: (
    template: WorkoutTemplate,
    dayOfWeek: DayOfWeek,
    repeatCompleted?: boolean,
  ) => void;
  onSelectDay: (dayOfWeek: DayOfWeek, allowCompleted?: boolean) => void;
  onCancelWorkout: () => void;
  onShowStretching: () => void;
  onChange: (update: (workout: Workout) => Workout) => void;
  actions: {
    addExercise: (workout: Workout, exercise: Exercise) => Workout;
    removeExercise: (workout: Workout, id: string) => Workout;
    moveExercise: (
      workout: Workout,
      index: number,
      direction: -1 | 1,
    ) => Workout;
    addSet: (workout: Workout, id: string) => Workout;
    removeSet: (workout: Workout, exerciseId: string, setId: string) => Workout;
    updateSet: (
      workout: Workout,
      exerciseId: string,
      setId: string,
      patch: Partial<WorkoutSet>,
    ) => Workout;
    setExerciseCompleted: (
      workout: Workout,
      exerciseId: string,
      completed: boolean,
    ) => Workout;
    updateIntervalSettings: (
      workout: Workout,
      exerciseId: string,
      patch: Partial<
        Pick<
          WorkoutExercise,
          | 'intervalPrepSeconds'
          | 'intervalWorkSeconds'
          | 'intervalRestSeconds'
          | 'intervalIterations'
        >
      >,
    ) => Workout;
    finish: (workout: Workout) => Workout;
  };
}

export function WorkoutView({
  workout,
  previousWorkouts,
  exercises,
  activeTemplate,
  today,
  selectedDay,
  completedDays,
  weekProgressReady,
  canStart = true,
  weightUnit,
  distanceUnit,
  onStart,
  onSelectDay,
  onCancelWorkout,
  onShowStretching,
  onChange,
  actions,
}: WorkoutViewProps) {
  const [localToday, setLocalToday] = useState(() => new Date());
  const [exerciseDetailsId, setExerciseDetailsId] = useState<string | null>(
    null,
  );
  const [exercisePickerOpen, setExercisePickerOpen] = useState(false);
  const [finishWarningOpen, setFinishWarningOpen] = useState(false);
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [exerciseToRemoveId, setExerciseToRemoveId] = useState<string | null>(
    null,
  );
  const [completedDayToConfirm, setCompletedDayToConfirm] =
    useState<DayOfWeek | null>(null);
  const [confirmedRepeatDay, setConfirmedRepeatDay] =
    useState<DayOfWeek | null>(null);
  useEffect(() => {
    const now = new Date();
    const nextLocalMidnight = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
    );
    const timeout = window.setTimeout(
      () => setLocalToday(new Date()),
      Math.max(0, nextLocalMidnight.getTime() - now.getTime() + 50),
    );
    return () => window.clearTimeout(timeout);
  }, [localToday]);
  const exerciseDetails = exercises.find(
    (exercise) => exercise.id === exerciseDetailsId,
  );
  const exerciseToRemove = workout?.exercises.find(
    (entry) => entry.id === exerciseToRemoveId,
  );
  const invalidStrengthSets = workout
    ? hasPartiallyFilledStrengthSet(workout)
    : false;
  const previousSetsByExercise = useMemo(() => {
    const entriesById = new Map<string, WorkoutExercise[]>();
    const entriesByName = new Map<string, WorkoutExercise[]>();
    const sortedWorkouts = [...previousWorkouts]
      .filter((item) => item.status === 'completed')
      .sort(
        (left, right) =>
          Date.parse(right.startedAt) - Date.parse(left.startedAt),
      );

    for (const previousWorkout of sortedWorkouts) {
      for (const previousExercise of previousWorkout.exercises) {
        if (
          previousExercise.exerciseType !== 'strength' &&
          previousExercise.exerciseType !== 'calisthenics'
        )
          continue;

        const idKey = previousExercise.exerciseId
          ? exerciseIdKey(
              previousExercise.exerciseId,
              previousExercise.exerciseType,
            )
          : null;
        const nameKey = exerciseNameKey(
          previousExercise.exerciseName,
          previousExercise.exerciseType,
        );
        if (idKey) addExerciseHistory(entriesById, idKey, previousExercise);
        addExerciseHistory(entriesByName, nameKey, previousExercise);
      }
    }

    return {
      byId: latestRecordedSets(entriesById),
      byName: latestRecordedSets(entriesByName),
    };
  }, [previousWorkouts]);
  if (!workout) {
    const activeDays = activePlanDays(activeTemplate?.activeSince, localToday);
    const scheduledExercises =
      activeTemplate?.exercises.filter(
        (exercise) => exercise.dayOfWeek === selectedDay,
      ) ?? [];
    const selectedDayName = activeTemplate?.dayNames?.find(
      (dayName) => dayName.dayOfWeek === selectedDay,
    )?.name;
    const selectedDayTitle =
      scheduledExercises.length === 0
        ? 'Rest'
        : selectedDayName?.trim() || 'Workout';
    const selectedDayCompleted = completedDays.includes(selectedDay);
    return (
      <section className="page-section">
        <div className="section-heading">
          <div>
            <span className="eyebrow">THIS WEEK · {weekdayName(today)}</span>
            <h2>
              {weekdayName(selectedDay)}{' '}
              <span className="day-heading-title">({selectedDayTitle})</span>
            </h2>
          </div>
          <button
            className="secondary"
            type="button"
            onClick={onShowStretching}
          >
            Show stretching
          </button>
        </div>
        {!activeTemplate ? (
          <p className="empty-state">
            Create a weekly template and set it active before starting a
            workout.
          </p>
        ) : (
          <article className="card today-workout-card">
            <div
              className="week-day-picker"
              role="group"
              aria-label="Choose a workout day"
            >
              {WEEKDAYS.map((day) => {
                const dayExercises = activeTemplate.exercises.filter(
                  (exercise) => exercise.dayOfWeek === day.value,
                );
                const dayName = activeTemplate.dayNames?.find(
                  (item) => item.dayOfWeek === day.value,
                )?.name;
                const dayTitle =
                  dayExercises.length === 0
                    ? 'Rest'
                    : dayName?.trim() || 'Workout';
                const isCompleted = completedDays.includes(day.value);
                const isSelected = selectedDay === day.value;
                return (
                  <button
                    className={`week-day-option${isSelected ? ' selected' : ''}${isCompleted ? ' completed' : ''}`}
                    type="button"
                    key={day.value}
                    aria-pressed={isSelected}
                    disabled={!weekProgressReady}
                    onClick={() => {
                      if (isCompleted) {
                        setConfirmedRepeatDay(null);
                        setCompletedDayToConfirm(day.value);
                      } else {
                        setConfirmedRepeatDay(null);
                        onSelectDay(day.value);
                      }
                    }}
                  >
                    <span>{day.label}</span>
                    <small>({dayTitle})</small>
                    {isCompleted && (
                      <small className="week-day-done">Done</small>
                    )}
                  </button>
                );
              })}
            </div>
            <div className="today-workout-summary">
              <div className="today-plan-status">
                <span className="active-badge">Active plan</span>
                {activeDays !== null && (
                  <span className="active-plan-duration">
                    Active for {activeDays} day{activeDays === 1 ? '' : 's'}
                  </span>
                )}
              </div>
              <h3>{activeTemplate.name}</h3>
              <p>
                {scheduledExercises.length === 0
                  ? `${weekdayName(selectedDay)} is a rest day.`
                  : `${scheduledExercises.length} exercise${scheduledExercises.length === 1 ? '' : 's'} scheduled for ${weekdayName(selectedDay)}.`}
              </p>
              <button
                className="full"
                type="button"
                disabled={
                  scheduledExercises.length === 0 ||
                  (selectedDayCompleted &&
                    confirmedRepeatDay !== selectedDay) ||
                  !weekProgressReady ||
                  !canStart
                }
                onClick={() => {
                  const repeatCompleted =
                    selectedDayCompleted && confirmedRepeatDay === selectedDay;
                  if (repeatCompleted) setConfirmedRepeatDay(null);
                  onStart(activeTemplate, selectedDay, repeatCompleted);
                }}
              >
                {selectedDayCompleted
                  ? `Repeat ${weekdayName(selectedDay)}'s workout`
                  : selectedDay === today
                    ? "Start today's workout"
                    : `Start ${weekdayName(selectedDay)}'s workout`}
              </button>
              {scheduledExercises.length > 0 && (
                <ul
                  className="scheduled-exercise-list"
                  aria-label="Scheduled exercises"
                >
                  {scheduledExercises.map((entry) => {
                    const exercise = exercises.find(
                      (exercise) => exercise.id === entry.exerciseId,
                    );

                    return (
                      <li key={entry.id}>
                        <ExercisePreview
                          className="scheduled-exercise-card"
                          name={entry.exerciseName}
                          exercise={exercise}
                        >
                          <strong>{entry.exerciseName}</strong>
                          <small>
                            {exerciseMuscleSummary(exercise ?? { muscles: [] })}
                          </small>
                        </ExercisePreview>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </article>
        )}
        {completedDayToConfirm !== null && (
          <ConfirmDialog
            eyebrow="WORKOUT ALREADY COMPLETED"
            title="Day already completed"
            message={`${weekdayName(completedDayToConfirm)} is already completed this week. Do you want to select it and do the workout again?`}
            confirmLabel="Select day"
            closeLabel="Close confirmation"
            onCancel={() => setCompletedDayToConfirm(null)}
            onConfirm={() => {
              onSelectDay(completedDayToConfirm, true);
              setConfirmedRepeatDay(completedDayToConfirm);
              setCompletedDayToConfirm(null);
            }}
          />
        )}
      </section>
    );
  }

  return (
    <section className="page-section workout-active-page">
      <div className="section-heading">
        <div>
          <span className="eyebrow">IN PROGRESS</span>
          <h2>{workout.name}</h2>
          {workout.templateDay != null && (
            <p className="target-summary">
              {weekdayName(workout.templateDay)} (
              {workout.templateDayName?.trim() || 'Workout'})
            </p>
          )}
        </div>
        <div className="inline-actions">
          <button
            className="secondary"
            type="button"
            onClick={onShowStretching}
          >
            Show stretching
          </button>
          <button
            className="secondary danger-text workout-mobile-action"
            type="button"
            aria-label="Cancel workout"
            title="Cancel workout"
            onClick={() => setCancelConfirmOpen(true)}
          >
            <svg
              className="workout-action-icon"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9" />
              <path d="m8 8 8 8M16 8l-8 8" />
            </svg>
            <span className="workout-action-label">Cancel workout</span>
          </button>
          <button
            className="danger workout-mobile-action"
            type="button"
            aria-label="Finish"
            title="Finish workout"
            onClick={() => {
              if (invalidStrengthSets) return;
              if (workout.exercises.some((entry) => !entry.completed)) {
                setFinishWarningOpen(true);
              } else {
                onChange(actions.finish);
              }
            }}
          >
            <svg
              className="workout-action-icon"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path d="M5 22V3h14v11H5" />
              <path
                d="M5 3h5v4H5zm9 0h5v4h-5zm-4 4h4v4h-4zm-5 4h5v3H5zm9 0h5v3h-5z"
                fill="currentColor"
                stroke="none"
              />
            </svg>
            <span className="workout-action-label">Finish</span>
          </button>
        </div>
      </div>

      <div className="stack">
        {workout.exercises.map((entry, exerciseIndex) => (
          <article
            className={`workout-card${entry.exerciseType !== 'cardio' ? ' workout-strength-card' : ''}${entry.completed ? ' workout-card-completed' : ''}`}
            key={entry.id}
          >
            {entry.completed ? (
              <div className="workout-completed-summary">
                <div className="workout-completed-info">
                  <span className="exercise-index">{exerciseIndex + 1}</span>
                  <WorkoutExerciseTitle
                    name={entry.exerciseName}
                    exerciseId={entry.exerciseId}
                    canOpenGuide={exercises.some(
                      (exercise) => exercise.id === entry.exerciseId,
                    )}
                    onOpen={(exerciseId) => setExerciseDetailsId(exerciseId)}
                  />
                  {entry.exerciseType !== 'strength' && (
                    <small className="type-badge">{entry.exerciseType}</small>
                  )}
                  <span className="workout-completed-badge">Completed</span>
                  <span className="workout-completed-count">
                    {entry.exerciseType === 'cardio'
                      ? '1 result'
                      : `${entry.sets.length} ${entry.sets.length === 1 ? 'set' : 'sets'}`}
                  </span>
                </div>
                <button
                  className="secondary workout-reopen-button"
                  type="button"
                  onClick={() =>
                    onChange((current) =>
                      actions.setExerciseCompleted(current, entry.id, false),
                    )
                  }
                  aria-label={`Reopen ${entry.exerciseName}`}
                >
                  Reopen
                </button>
              </div>
            ) : (
              <>
                <div
                  className={
                    entry.exerciseType !== 'cardio'
                      ? 'workout-strength-info'
                      : 'workout-card-main'
                  }
                >
                  <header>
                    <div>
                      <span className="exercise-index">
                        {exerciseIndex + 1}
                      </span>
                      <WorkoutExerciseTitle
                        name={entry.exerciseName}
                        exerciseId={entry.exerciseId}
                        canOpenGuide={exercises.some(
                          (exercise) => exercise.id === entry.exerciseId,
                        )}
                        onOpen={(exerciseId) =>
                          setExerciseDetailsId(exerciseId)
                        }
                      />
                      {entry.exerciseType !== 'strength' && (
                        <small className="type-badge">
                          {entry.exerciseType}
                        </small>
                      )}
                    </div>
                    <div className="inline-actions">
                      <button
                        className="icon-button danger-text"
                        type="button"
                        aria-label={`Remove ${entry.exerciseName}`}
                        onClick={() => setExerciseToRemoveId(entry.id)}
                      >
                        ×
                      </button>
                    </div>
                  </header>
                  <TargetSummary exercise={entry} distanceUnit={distanceUnit} />
                </div>

                {entry.exerciseType === 'cardio' ? (
                  <CardioWorkout
                    entry={entry}
                    distanceUnit={distanceUnit}
                    onChange={onChange}
                    actions={actions}
                  />
                ) : entry.exerciseType === 'calisthenics' ? (
                  <CalisthenicsSets
                    entry={entry}
                    previousSets={findPreviousSets(
                      previousSetsByExercise,
                      entry,
                    )}
                    onChange={onChange}
                    actions={actions}
                  />
                ) : (
                  <StrengthSets
                    entry={entry}
                    previousSets={findPreviousSets(
                      previousSetsByExercise,
                      entry,
                    )}
                    weightUnit={weightUnit}
                    onChange={onChange}
                    actions={actions}
                  />
                )}
                <div className="workout-exercise-footer">
                  <div
                    className="inline-actions workout-reorder-controls"
                    role="group"
                    aria-label={`Reorder ${entry.exerciseName}`}
                  >
                    <button
                      className="icon-button"
                      type="button"
                      aria-label={`Move ${entry.exerciseName} up`}
                      title="Move exercise up"
                      disabled={exerciseIndex === 0}
                      onClick={() =>
                        onChange((current) =>
                          actions.moveExercise(current, exerciseIndex, -1),
                        )
                      }
                    >
                      ↑
                    </button>
                    <button
                      className="icon-button"
                      type="button"
                      aria-label={`Move ${entry.exerciseName} down`}
                      title="Move exercise down"
                      disabled={exerciseIndex === workout.exercises.length - 1}
                      onClick={() =>
                        onChange((current) =>
                          actions.moveExercise(current, exerciseIndex, 1),
                        )
                      }
                    >
                      ↓
                    </button>
                  </div>
                  <button
                    className="secondary workout-complete-button"
                    type="button"
                    disabled={
                      entry.exerciseType === 'strength' &&
                      entry.sets.some(isStrengthSetPartiallyEntered)
                    }
                    onClick={() =>
                      onChange((current) =>
                        actions.setExerciseCompleted(current, entry.id, true),
                      )
                    }
                    aria-label={`Mark ${entry.exerciseName} as completed`}
                  >
                    ✓ Mark complete
                  </button>
                </div>
              </>
            )}
          </article>
        ))}
      </div>
      <button
        className="secondary full workout-add-exercise"
        type="button"
        disabled={workout.exercises.length >= MAX_WORKOUT_EXERCISES}
        onClick={() => setExercisePickerOpen(true)}
      >
        + Add exercise
      </button>
      {exerciseDetails && (
        <ExerciseDetailsModal
          exercise={exerciseDetails}
          onClose={() => setExerciseDetailsId(null)}
        />
      )}
      {exercisePickerOpen && (
        <ExercisePicker
          contextLabel="workout"
          selectionMode="single"
          exercises={exercises}
          getAddedCount={(exerciseId) =>
            workout.exercises.filter((entry) => entry.exerciseId === exerciseId)
              .length
          }
          onAdd={(exercise) =>
            onChange((current) => actions.addExercise(current, exercise))
          }
          onClose={() => setExercisePickerOpen(false)}
        />
      )}
      {exerciseToRemove && (
        <ConfirmDialog
          eyebrow="REMOVE EXERCISE"
          title={`Remove ${exerciseToRemove.exerciseName}?`}
          message="This exercise and its recorded sets and progress will be removed from this workout only. Your template and Exercise Library will not change."
          confirmLabel="Remove exercise"
          cancelLabel="Keep exercise"
          closeLabel="Close removal confirmation"
          onCancel={() => setExerciseToRemoveId(null)}
          onConfirm={() => {
            setExerciseToRemoveId(null);
            onChange((current) =>
              actions.removeExercise(current, exerciseToRemove.id),
            );
          }}
        />
      )}
      {finishWarningOpen && (
        <ConfirmDialog
          eyebrow="WORKOUT INCOMPLETE"
          title="Some exercises aren't complete"
          message={incompleteExerciseMessage(workout)}
          confirmLabel="Finish anyway"
          cancelLabel="Keep working"
          closeLabel="Keep working"
          onCancel={() => setFinishWarningOpen(false)}
          onConfirm={() => {
            setFinishWarningOpen(false);
            onChange(actions.finish);
          }}
        />
      )}
      {cancelConfirmOpen && (
        <ConfirmDialog
          eyebrow="CANCEL WORKOUT"
          title="Cancel this workout?"
          message="This workout and its progress will be deleted. The selected day will remain available this week."
          confirmLabel="Cancel workout"
          cancelLabel="Keep working"
          closeLabel="Keep working"
          onCancel={() => setCancelConfirmOpen(false)}
          onConfirm={() => {
            setCancelConfirmOpen(false);
            onCancelWorkout();
          }}
        />
      )}
    </section>
  );
}

type WorkoutEntry = Workout['exercises'][number];
type WorkoutActions = WorkoutViewProps['actions'];

function incompleteExerciseMessage(workout: Workout) {
  const incompleteCount = workout.exercises.filter(
    (exercise) => !exercise.completed,
  ).length;
  const exerciseWord = incompleteCount === 1 ? 'exercise is' : 'exercises are';
  return `${incompleteCount} ${exerciseWord} not marked complete. You can keep working or finish the workout anyway.`;
}

function WorkoutExerciseTitle({
  name,
  exerciseId,
  canOpenGuide,
  onOpen,
}: {
  name: string;
  exerciseId: string | null;
  canOpenGuide: boolean;
  onOpen: (exerciseId: string) => void;
}) {
  return canOpenGuide && exerciseId ? (
    <button
      className="workout-exercise-title"
      type="button"
      aria-label={`How to do ${name}`}
      onClick={() => onOpen(exerciseId)}
    >
      {name}
    </button>
  ) : (
    <strong className="workout-exercise-title-static">{name}</strong>
  );
}

function TargetSummary({
  exercise,
  distanceUnit,
}: {
  exercise: WorkoutEntry;
  distanceUnit: DistanceUnit;
}) {
  if (exercise.exerciseType === 'cardio') {
    const targetDistance =
      exercise.cardioMode === 'interval' ? null : exercise.targetDistance;
    const target =
      exercise.cardioMode === 'interval'
        ? `Interval · ${exercise.intervalIterations ?? 0} rounds · Prep ${formatClock(exercise.intervalPrepSeconds ?? 0)} · Work ${formatClock(exercise.intervalWorkSeconds ?? 0)} · Rest ${formatClock(exercise.intervalRestSeconds ?? 0)}`
        : exercise.targetDurationSeconds == null
          ? null
          : formatClock(exercise.targetDurationSeconds);
    if (target == null && targetDistance == null) return null;
    return (
      <p className="target-summary">
        Target:{' '}
        {[
          target,
          targetDistance == null
            ? null
            : `${convertDistance(targetDistance, exercise.targetDistanceUnit, distanceUnit)} ${distanceUnit}`,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
    );
  }
  if (exercise.targetSets == null && exercise.targetReps == null) return null;
  return (
    <p className="target-summary">
      Target: {exercise.targetSets ?? '—'} sets × {exercise.targetReps ?? '—'}{' '}
      reps
    </p>
  );
}

function StrengthSets({
  entry,
  previousSets,
  weightUnit,
  onChange,
  actions,
}: {
  entry: WorkoutEntry;
  previousSets: WorkoutSet[];
  weightUnit: WeightUnit;
  onChange: WorkoutViewProps['onChange'];
  actions: WorkoutActions;
}) {
  return (
    <div className="workout-strength-sets">
      <div className="strength-workout-grid-scroll">
        <div className="strength-workout-grid">
          {entry.sets.map((set, setIndex) => {
            const previousSet = previousSets[setIndex];
            const invalidSet = isStrengthSetPartiallyEntered(set);
            return (
              <div className="strength-grid-set" key={set.id}>
                <div className="strength-grid-set-heading">
                  <span>Set {setIndex + 1}</span>
                  <RemoveEffort
                    label={`Remove ${entry.exerciseName} set ${setIndex + 1}`}
                    onClick={() =>
                      onChange((current) =>
                        actions.removeSet(current, entry.id, set.id),
                      )
                    }
                  />
                </div>
                <div className="strength-grid-cell strength-grid-weight">
                  <div className="strength-grid-number-unit">
                    <input
                      autoComplete="off"
                      aria-label={`${entry.exerciseName} weight set ${setIndex + 1}`}
                      placeholder={
                        previousSet?.weight == null
                          ? 'Wt'
                          : String(
                              displayWeight(
                                previousSet.weight,
                                previousSet.weightUnit,
                                weightUnit,
                              ),
                            )
                      }
                      inputMode="decimal"
                      type="number"
                      min="0"
                      max="100000"
                      step="any"
                      aria-invalid={invalidSet}
                      value={displayWeight(
                        set.weight,
                        set.weightUnit,
                        weightUnit,
                      )}
                      onChange={(event) =>
                        updateEffort(onChange, actions, entry.id, set.id, {
                          weight:
                            event.target.value === ''
                              ? null
                              : Number(event.target.value),
                          weightUnit,
                        })
                      }
                    />
                    <span className="unit-label">{weightUnit}</span>
                  </div>
                </div>
                <div className="strength-grid-cell strength-grid-reps">
                  <input
                    autoComplete="off"
                    aria-label={`${entry.exerciseName} repetitions set ${setIndex + 1}`}
                    placeholder={
                      previousSet?.reps == null
                        ? 'Reps'
                        : String(previousSet.reps)
                    }
                    inputMode="numeric"
                    type="number"
                    min="0"
                    max="9999"
                    aria-invalid={invalidSet}
                    value={set.reps ?? ''}
                    onChange={(event) =>
                      updateEffort(onChange, actions, entry.id, set.id, {
                        reps:
                          event.target.value === ''
                            ? null
                            : Number(event.target.value),
                      })
                    }
                  />
                </div>
              </div>
            );
          })}
          <div className="strength-grid-add">
            <span className="strength-grid-set-heading">Sets</span>
            <button
              className="secondary"
              type="button"
              disabled={entry.sets.length >= MAX_WORKOUT_SETS}
              onClick={() =>
                onChange((current) => actions.addSet(current, entry.id))
              }
            >
              + Add set
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function CalisthenicsSets({
  entry,
  previousSets,
  onChange,
  actions,
}: {
  entry: WorkoutEntry;
  previousSets: WorkoutSet[];
  onChange: WorkoutViewProps['onChange'];
  actions: WorkoutActions;
}) {
  return (
    <div className="workout-strength-sets">
      <div className="strength-workout-grid-scroll">
        <div className="strength-workout-grid">
          {entry.sets.map((set, setIndex) => {
            const previousSet = previousSets[setIndex];
            return (
              <div
                className="strength-grid-set calisthenics-grid-set"
                key={set.id}
              >
                <div className="strength-grid-set-heading">
                  <span>Set {setIndex + 1}</span>
                  <RemoveEffort
                    label={`Remove ${entry.exerciseName} set ${setIndex + 1}`}
                    onClick={() =>
                      onChange((current) =>
                        actions.removeSet(current, entry.id, set.id),
                      )
                    }
                  />
                </div>
                <div className="strength-grid-cell strength-grid-reps">
                  <input
                    autoComplete="off"
                    aria-label={`${entry.exerciseName} repetitions set ${setIndex + 1}`}
                    placeholder={
                      previousSet?.reps == null
                        ? 'Reps'
                        : String(previousSet.reps)
                    }
                    inputMode="numeric"
                    type="number"
                    min="0"
                    max="9999"
                    value={set.reps ?? ''}
                    onChange={(event) =>
                      updateEffort(onChange, actions, entry.id, set.id, {
                        reps:
                          event.target.value === ''
                            ? null
                            : Number(event.target.value),
                      })
                    }
                  />
                </div>
              </div>
            );
          })}
          <div className="strength-grid-add calisthenics-grid-add">
            <span className="strength-grid-set-heading">Sets</span>
            <button
              className="secondary"
              type="button"
              disabled={entry.sets.length >= MAX_WORKOUT_SETS}
              onClick={() =>
                onChange((current) => actions.addSet(current, entry.id))
              }
            >
              + Add set
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function CardioWorkout({
  entry,
  distanceUnit,
  onChange,
  actions,
}: {
  entry: WorkoutEntry;
  distanceUnit: DistanceUnit;
  onChange: WorkoutViewProps['onChange'];
  actions: WorkoutActions;
}) {
  const recordedResult = entry.sets[0];
  if (entry.cardioMode === 'interval') {
    return (
      <IntervalTimer
        entry={entry}
        recordedResult={recordedResult}
        onChange={onChange}
        actions={actions}
      />
    );
  }
  if (!recordedResult) return null;
  return (
    <div className="cardio-workout-inputs">
      <DurationInput
        label={`${entry.exerciseName} duration`}
        value={recordedResult.durationSeconds}
        onChange={(durationSeconds) =>
          updateEffort(onChange, actions, entry.id, recordedResult.id, {
            durationSeconds,
          })
        }
      />
      <label className="cardio-distance-input">
        Distance ({distanceUnit})
        <span className="number-unit">
          <input
            autoComplete="off"
            aria-label={`${entry.exerciseName} distance`}
            inputMode="decimal"
            type="number"
            min="0"
            max="100000"
            step="any"
            value={
              convertDistance(
                recordedResult.distance,
                recordedResult.distanceUnit,
                distanceUnit,
              ) ?? ''
            }
            onChange={(event) =>
              updateEffort(onChange, actions, entry.id, recordedResult.id, {
                distance:
                  event.target.value === '' ? null : Number(event.target.value),
                distanceUnit,
              })
            }
          />
          <span className="unit-label">{distanceUnit}</span>
        </span>
      </label>
    </div>
  );
}

function DurationInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const minutes = value == null ? '' : Math.floor(value / 60);
  const seconds = value == null ? '' : value % 60;
  function updatePart(part: 'minutes' | 'seconds', raw: string) {
    const parsed = durationPart(raw, part);
    if (parsed === undefined) return;
    if (raw === '' && value == null) return;
    const nextMinutes =
      part === 'minutes' ? parsed : minutes === '' ? 0 : Number(minutes);
    const nextSeconds =
      part === 'seconds' ? parsed : seconds === '' ? 0 : Number(seconds);
    const total = Math.max(0, nextMinutes * 60 + nextSeconds);
    onChange(total === 0 ? null : total);
  }
  return (
    <fieldset className="duration-input">
      <legend>{label}</legend>
      <label>
        <span className="sr-only">{label} minutes</span>
        <input
          autoComplete="off"
          aria-label={`${label} minutes`}
          inputMode="numeric"
          type="number"
          min="0"
          max={Math.floor(MAX_DURATION_SECONDS / 60)}
          value={minutes}
          onChange={(event) => updatePart('minutes', event.target.value)}
        />
        <span>min</span>
      </label>
      <label>
        <span className="sr-only">{label} seconds</span>
        <input
          autoComplete="off"
          aria-label={`${label} seconds`}
          inputMode="numeric"
          type="number"
          min="0"
          max="59"
          value={seconds}
          onChange={(event) => updatePart('seconds', event.target.value)}
        />
        <span>sec</span>
      </label>
    </fieldset>
  );
}

interface IntervalStage {
  name: 'Prep' | 'Work' | 'Rest';
  iteration: number | null;
  durationSeconds: number;
}

interface TimerEvent {
  atMs: number;
  kind: 'countdown' | 'transition';
  number?: number;
}

interface TimerRun {
  status: 'idle' | 'running' | 'paused' | 'complete';
  elapsedMs: number;
  startedAt: number | null;
  skippedWorkMs: number;
}

function IntervalTimer({
  entry,
  recordedResult,
  onChange,
  actions,
}: {
  entry: WorkoutEntry;
  recordedResult: WorkoutSet | undefined;
  onChange: WorkoutViewProps['onChange'];
  actions: WorkoutActions;
}) {
  const stages = useMemo(() => buildIntervalStages(entry), [entry]);
  const totalMs = stages.reduce(
    (total, stage) => total + stage.durationSeconds * 1000,
    0,
  );
  const resultTooLong =
    (entry.intervalWorkSeconds ?? 0) * (entry.intervalIterations ?? 0) >
    MAX_DURATION_SECONDS;
  const timerEvents = useMemo(() => buildTimerEvents(stages), [stages]);
  const checkpointKey = `spotter-interval-timer:${entry.id}`;
  const [run, setRun] = useState<TimerRun>(() =>
    restoreTimerRun(checkpointKey),
  );
  const [displayElapsedMs, setDisplayElapsedMs] = useState(0);
  const [soundReady, setSoundReady] = useState(false);
  const audioContext = useRef<AudioContext | null>(null);
  const playedEvents = useRef(new Set<number>());
  const lastElapsedMs = useRef(0);

  useEffect(
    () => () => {
      const context = audioContext.current;
      if (context && typeof context.close === 'function')
        void context.close().catch(() => {});
    },
    [],
  );

  useEffect(() => {
    if (run.status !== 'running' || run.startedAt == null) return;
    const startedAt = run.startedAt;
    const baseElapsed = run.elapsedMs;
    const interval = window.setInterval(() => {
      const elapsedMs = Math.min(
        totalMs,
        baseElapsed + performance.now() - startedAt,
      );
      if (elapsedMs < lastElapsedMs.current) return;
      setDisplayElapsedMs(elapsedMs);
      for (const timerEvent of timerEvents) {
        if (
          timerEvent.atMs <= lastElapsedMs.current ||
          timerEvent.atMs > elapsedMs ||
          playedEvents.current.has(timerEvent.atMs)
        ) {
          continue;
        }
        playedEvents.current.add(timerEvent.atMs);
        if (elapsedMs - timerEvent.atMs < 1_000) {
          playBeep(audioContext.current, timerEvent.number);
        }
      }
      lastElapsedMs.current = elapsedMs;
      if (elapsedMs >= totalMs) {
        window.clearInterval(interval);
        clearTimerCheckpoint(checkpointKey);
        setRun({
          status: 'complete',
          elapsedMs: totalMs,
          startedAt: null,
          skippedWorkMs: run.skippedWorkMs,
        });
        if (recordedResult) {
          const durationSeconds = intervalWorkDurationSeconds(
            entry,
            run.skippedWorkMs,
          );
          onChange((current) =>
            actions.updateSet(current, entry.id, recordedResult.id, {
              durationSeconds,
              completed: true,
            }),
          );
        }
      }
    }, 100);
    return () => window.clearInterval(interval);
  }, [
    actions,
    checkpointKey,
    entry,
    onChange,
    recordedResult,
    run.status,
    run.startedAt,
    run.elapsedMs,
    run.skippedWorkMs,
    timerEvents,
    totalMs,
  ]);

  const elapsedMs = run.status === 'running' ? displayElapsedMs : run.elapsedMs;
  const currentStage = stageAtElapsed(stages, elapsedMs);

  function start() {
    activateAudio();
    const now = performance.now();
    if (run.status === 'paused') {
      lastElapsedMs.current = run.elapsedMs;
      saveTimerCheckpoint(checkpointKey, {
        status: 'running',
        elapsedMs: run.elapsedMs,
        startedAtWallMs: Date.now(),
        skippedWorkMs: run.skippedWorkMs,
      });
      setRun({ ...run, status: 'running', startedAt: now });
      return;
    }
    playedEvents.current.clear();
    lastElapsedMs.current = -1;
    setDisplayElapsedMs(0);
    saveTimerCheckpoint(checkpointKey, {
      status: 'running',
      elapsedMs: 0,
      startedAtWallMs: Date.now(),
      skippedWorkMs: 0,
    });
    setRun({
      status: 'running',
      elapsedMs: 0,
      startedAt: now,
      skippedWorkMs: 0,
    });
  }

  function reset() {
    clearTimerCheckpoint(checkpointKey);
    setRun({
      status: 'idle',
      elapsedMs: 0,
      startedAt: null,
      skippedWorkMs: 0,
    });
    setDisplayElapsedMs(0);
    playedEvents.current.clear();
    lastElapsedMs.current = 0;
  }

  function pause() {
    const nowElapsed = Math.min(
      totalMs,
      run.elapsedMs +
        (run.startedAt == null ? 0 : performance.now() - run.startedAt),
    );
    saveTimerCheckpoint(checkpointKey, {
      status: 'paused',
      elapsedMs: nowElapsed,
      startedAtWallMs: null,
      skippedWorkMs: run.skippedWorkMs,
    });
    setRun({
      status: 'paused',
      elapsedMs: nowElapsed,
      startedAt: null,
      skippedWorkMs: run.skippedWorkMs,
    });
    setDisplayElapsedMs(nowElapsed);
    lastElapsedMs.current = nowElapsed;
  }

  function skipStage() {
    if (run.status !== 'running' || run.startedAt == null) return;
    const now = performance.now();
    const currentElapsedMs = Math.min(
      totalMs,
      run.elapsedMs + now - run.startedAt,
    );
    const currentStage = stageAtElapsed(stages, currentElapsedMs);
    if (!currentStage) return;

    const skippedWorkMs =
      run.skippedWorkMs +
      (currentStage.stage.name === 'Work'
        ? Math.max(0, currentStage.endMs - currentElapsedMs)
        : 0);
    const nextElapsedMs = currentStage.endMs;
    lastElapsedMs.current = nextElapsedMs;
    setDisplayElapsedMs(nextElapsedMs);
    playBeep(audioContext.current);

    if (nextElapsedMs >= totalMs) {
      clearTimerCheckpoint(checkpointKey);
      setRun({
        status: 'complete',
        elapsedMs: totalMs,
        startedAt: null,
        skippedWorkMs,
      });
      if (recordedResult) {
        onChange((current) =>
          actions.updateSet(current, entry.id, recordedResult.id, {
            durationSeconds: intervalWorkDurationSeconds(entry, skippedWorkMs),
            completed: true,
          }),
        );
      }
      return;
    }

    saveTimerCheckpoint(checkpointKey, {
      status: 'running',
      elapsedMs: nextElapsedMs,
      startedAtWallMs: Date.now(),
      skippedWorkMs,
    });
    setRun({
      status: 'running',
      elapsedMs: nextElapsedMs,
      startedAt: now,
      skippedWorkMs,
    });
  }

  function updateIntervalSettings(
    patch: Partial<
      Pick<
        WorkoutExercise,
        | 'intervalPrepSeconds'
        | 'intervalWorkSeconds'
        | 'intervalRestSeconds'
        | 'intervalIterations'
      >
    >,
  ) {
    onChange((current) =>
      actions.updateIntervalSettings(current, entry.id, patch),
    );
  }

  return (
    <div className="cardio-interval-workout">
      {run.status === 'idle' && (
        <div className="interval-settings">
          <strong>Interval settings</strong>
          <DurationInput
            label={`${entry.exerciseName} prep time`}
            value={entry.intervalPrepSeconds ?? 0}
            onChange={(intervalPrepSeconds) =>
              updateIntervalSettings({
                intervalPrepSeconds: intervalPrepSeconds ?? 0,
              })
            }
          />
          <DurationInput
            label={`${entry.exerciseName} work time`}
            value={entry.intervalWorkSeconds ?? 30}
            onChange={(intervalWorkSeconds) =>
              updateIntervalSettings({
                intervalWorkSeconds: intervalWorkSeconds ?? 1,
              })
            }
          />
          <DurationInput
            label={`${entry.exerciseName} rest time`}
            value={entry.intervalRestSeconds ?? 0}
            onChange={(intervalRestSeconds) =>
              updateIntervalSettings({
                intervalRestSeconds: intervalRestSeconds ?? 0,
              })
            }
          />
          <label className="interval-iterations-field">
            Iterations
            <input
              autoComplete="off"
              aria-label={`${entry.exerciseName} interval iterations`}
              inputMode="numeric"
              type="number"
              min="1"
              max="999"
              value={entry.intervalIterations ?? 8}
              onChange={(event) =>
                updateIntervalSettings({
                  intervalIterations: Math.max(
                    1,
                    Math.min(999, Number(event.target.value) || 1),
                  ),
                })
              }
            />
          </label>
        </div>
      )}
      <div className="interval-timer" aria-live="polite">
        <div className="interval-timer-readout">
          <span>
            {currentStage?.stage.name ??
              (run.status === 'complete' ? 'Complete' : 'Ready')}
          </span>
          {currentStage?.stage.iteration != null && (
            <small>
              Round {currentStage.stage.iteration} of {entry.intervalIterations}
            </small>
          )}
          <strong>{formatClock(currentStage?.remainingSeconds ?? 0)}</strong>
        </div>
        <div className="inline-actions">
          {run.status === 'running' ? (
            <>
              <button className="secondary" type="button" onClick={pause}>
                Pause
              </button>
              {currentStage && (
                <button className="secondary" type="button" onClick={skipStage}>
                  Skip {currentStage.stage.name.toLowerCase()}
                </button>
              )}
            </>
          ) : (
            <>
              <button type="button" disabled={resultTooLong} onClick={start}>
                {run.status === 'paused'
                  ? 'Resume timer'
                  : run.status === 'complete'
                    ? 'Start again'
                    : 'Start interval timer'}
              </button>
              {run.status === 'idle' && (
                <small className="interval-total-duration">
                  Total workout time: {formatClock(totalMs / 1000)}
                </small>
              )}
            </>
          )}
          {run.status === 'running' &&
            !soundReady &&
            typeof window.AudioContext !== 'undefined' && (
              <button
                className="secondary"
                type="button"
                onClick={activateAudio}
              >
                Enable beeps
              </button>
            )}
          {run.status !== 'idle' && (
            <button className="secondary" type="button" onClick={reset}>
              Reset
            </button>
          )}
        </div>
      </div>
      {resultTooLong && (
        <p role="alert">
          Reduce work time or rounds: recorded work time cannot exceed seven
          days.
        </p>
      )}
    </div>
  );

  function activateAudio() {
    try {
      let context = audioContext.current;
      if (context == null && typeof window.AudioContext !== 'undefined') {
        context = new window.AudioContext();
        audioContext.current = context;
      }
      if (context?.state === 'suspended') {
        void context
          .resume()
          .then(() => setSoundReady(context?.state === 'running'))
          .catch(() => setSoundReady(false));
      } else {
        setSoundReady(context?.state === 'running');
      }
    } catch {
      setSoundReady(false);
    }
  }
}

function restoreTimerRun(key: string): TimerRun {
  const idle: TimerRun = {
    status: 'idle',
    elapsedMs: 0,
    startedAt: null,
    skippedWorkMs: 0,
  };
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return idle;
    const checkpoint = JSON.parse(saved) as {
      status?: unknown;
      elapsedMs?: unknown;
      startedAtWallMs?: unknown;
      skippedWorkMs?: unknown;
    };
    const elapsedMs = Number(checkpoint.elapsedMs);
    const skippedWorkMs = Number(checkpoint.skippedWorkMs ?? 0);
    if (
      !Number.isFinite(elapsedMs) ||
      elapsedMs < 0 ||
      !Number.isFinite(skippedWorkMs) ||
      skippedWorkMs < 0
    )
      return idle;
    if (checkpoint.status === 'paused') {
      return { status: 'paused', elapsedMs, startedAt: null, skippedWorkMs };
    }
    if (
      checkpoint.status === 'running' &&
      typeof checkpoint.startedAtWallMs === 'number' &&
      Number.isFinite(checkpoint.startedAtWallMs)
    ) {
      const elapsedSinceStart = Math.max(
        0,
        Date.now() - checkpoint.startedAtWallMs,
      );
      return {
        status: 'running',
        elapsedMs,
        startedAt: performance.now() - elapsedSinceStart,
        skippedWorkMs,
      };
    }
  } catch {
    return idle;
  }
  return idle;
}

function saveTimerCheckpoint(
  key: string,
  checkpoint: {
    status: 'running' | 'paused';
    elapsedMs: number;
    startedAtWallMs: number | null;
    skippedWorkMs: number;
  },
) {
  try {
    localStorage.setItem(key, JSON.stringify(checkpoint));
  } catch {
    // The timer continues if local browser storage is unavailable.
  }
}

function clearTimerCheckpoint(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // The timer continues if local browser storage is unavailable.
  }
}

function buildIntervalStages(entry: WorkoutEntry): IntervalStage[] {
  const iterations = entry.intervalIterations ?? 1;
  const stages: IntervalStage[] = [];
  if ((entry.intervalPrepSeconds ?? 0) > 0) {
    stages.push({
      name: 'Prep',
      iteration: null,
      durationSeconds: entry.intervalPrepSeconds!,
    });
  }
  for (let iteration = 1; iteration <= iterations; iteration += 1) {
    stages.push({
      name: 'Work',
      iteration,
      durationSeconds: entry.intervalWorkSeconds ?? 1,
    });
    if (iteration < iterations && (entry.intervalRestSeconds ?? 0) > 0) {
      stages.push({
        name: 'Rest',
        iteration,
        durationSeconds: entry.intervalRestSeconds!,
      });
    }
  }
  return stages;
}

function intervalWorkDurationSeconds(
  entry: WorkoutEntry,
  skippedWorkMs: number,
) {
  const plannedWorkSeconds =
    (entry.intervalWorkSeconds ?? 0) * (entry.intervalIterations ?? 0);
  return Math.max(0, Math.round(plannedWorkSeconds - skippedWorkMs / 1000));
}

function buildTimerEvents(stages: IntervalStage[]): TimerEvent[] {
  const events: TimerEvent[] = [];
  let stageStartMs = 0;
  stages.forEach((stage, index) => {
    if (index > 0) events.push({ atMs: stageStartMs, kind: 'transition' });
    for (
      let count = Math.min(5, stage.durationSeconds);
      count >= 1;
      count -= 1
    ) {
      events.push({
        atMs: stageStartMs + (stage.durationSeconds - count) * 1000,
        kind: 'countdown',
        number: count,
      });
    }
    stageStartMs += stage.durationSeconds * 1000;
  });
  if (stages.length > 0)
    events.push({ atMs: stageStartMs, kind: 'transition' });
  return events.sort((left, right) => left.atMs - right.atMs);
}

function stageAtElapsed(stages: IntervalStage[], elapsedMs: number) {
  let stageStartMs = 0;
  for (const stage of stages) {
    const stageEndMs = stageStartMs + stage.durationSeconds * 1000;
    if (elapsedMs < stageEndMs) {
      return {
        stage,
        endMs: stageEndMs,
        remainingSeconds: Math.ceil((stageEndMs - elapsedMs) / 1000),
      };
    }
    stageStartMs = stageEndMs;
  }
  return undefined;
}

function playBeep(context: AudioContext | null, number?: number) {
  if (!context || context.state !== 'running') return;
  const oscillator = context.createOscillator();
  const volume = context.createGain();
  oscillator.type = 'sine';
  oscillator.frequency.value = number == null ? 880 : 440 + (6 - number) * 45;
  volume.gain.setValueAtTime(0.0001, context.currentTime);
  volume.gain.exponentialRampToValueAtTime(0.16, context.currentTime + 0.012);
  volume.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.16);
  oscillator.connect(volume);
  volume.connect(context.destination);
  oscillator.start();
  oscillator.stop(context.currentTime + 0.17);
}

function formatClock(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function updateEffort(
  onChange: WorkoutViewProps['onChange'],
  actions: WorkoutActions,
  exerciseId: string,
  effortId: string,
  patch: Partial<WorkoutSet>,
) {
  onChange((current) =>
    actions.updateSet(current, exerciseId, effortId, patch),
  );
}

function RemoveEffort({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      className="icon-button danger-text"
      type="button"
      aria-label={label}
      onClick={onClick}
    >
      ×
    </button>
  );
}

function displayWeight(
  weight: number | null,
  recordedUnit: WorkoutSet['weightUnit'],
  displayUnit: WeightUnit,
) {
  return convertWeight(weight, recordedUnit, displayUnit) ?? '';
}

type PreviousSetsIndex = {
  byId: Map<string, WorkoutSet[]>;
  byName: Map<string, WorkoutSet[]>;
};

function addExerciseHistory(
  index: Map<string, WorkoutExercise[]>,
  key: string,
  exercise: WorkoutExercise,
) {
  const entries = index.get(key);
  if (entries) entries.push(exercise);
  else index.set(key, [exercise]);
}

function latestRecordedSets(
  index: Map<string, WorkoutExercise[]>,
): Map<string, WorkoutSet[]> {
  const result = new Map<string, WorkoutSet[]>();
  for (const [key, entries] of index) {
    const latestWithValues = entries.find((entry) =>
      entry.sets.some(
        (set) =>
          set.reps != null ||
          (entry.exerciseType === 'strength' && set.weight != null),
      ),
    );
    if (latestWithValues) {
      result.set(
        key,
        [...latestWithValues.sets].sort(
          (left, right) => left.position - right.position,
        ),
      );
    }
  }
  return result;
}

function findPreviousSets(
  index: PreviousSetsIndex,
  exercise: WorkoutExercise,
): WorkoutSet[] {
  const byId = exercise.exerciseId
    ? index.byId.get(exerciseIdKey(exercise.exerciseId, exercise.exerciseType))
    : undefined;
  return (
    byId ??
    index.byName.get(
      exerciseNameKey(exercise.exerciseName, exercise.exerciseType),
    ) ??
    []
  );
}

function exerciseIdKey(id: string, type: Exercise['exerciseType']) {
  return `${type}:${id}`;
}

function exerciseNameKey(name: string, type: Exercise['exerciseType']) {
  return `${type}:${name.trim().toLocaleLowerCase()}`;
}
