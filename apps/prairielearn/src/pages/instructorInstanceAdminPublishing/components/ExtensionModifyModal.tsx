import { Temporal } from '@js-temporal/polyfill';
import { useMutation } from '@tanstack/react-query';
import clsx from 'clsx';
import { type ReactNode, useState } from 'react';
import { Alert, Modal } from 'react-bootstrap';
import { Controller, useForm } from 'react-hook-form';
import z from 'zod';

import { run } from '@prairielearn/run';

import { JalaliDateTimePicker } from '../../../components/JalaliDateTimePicker.js';
import { parseUniqueValuesFromString } from '../../../lib/string-util.js';
import { plainDateTimeStringToDate } from '../utils/dateUtils.js';

export type ExtensionModifyModalData =
  | { type: 'add'; endDate: string }
  | { type: 'edit'; endDate: string; extensionId: string; name: string; uids: string };

interface ExtensionFormValues {
  name: string;
  end_date: string;
  uids: string;
}

const MAX_UIDS = 1000;

export function ExtensionModifyModal({
  data,
  currentUnpublishText,
  courseInstanceEndDate,
  courseInstanceTimezone,
  csrfToken,
  show,
  onHide,
  onExited,
  onSuccess,
}: {
  data: ExtensionModifyModalData | null;
  currentUnpublishText: ReactNode;
  courseInstanceEndDate: Date | null;
  courseInstanceTimezone: string;
  csrfToken: string;
  show: boolean;
  onHide: () => void;
  onExited: () => void;
  onSuccess: () => void;
}) {
  const [stage, setStage] = useState<
    { type: 'editing' } | { type: 'confirming'; unenrolledUids: string[] }
  >({ type: 'editing' });

  const defaultValues = run(() => {
    if (data === null) return { end_date: '', name: '', uids: '' };
    if (data.type === 'add') return { end_date: data.endDate, name: '', uids: '' };
    return { end_date: data.endDate, name: data.name, uids: data.uids };
  });

  const {
    control,
    register,
    handleSubmit,
    setValue,
    watch,
    trigger,
    formState: { errors },
  } = useForm<ExtensionFormValues>({
    values: defaultValues,
    mode: 'onSubmit',
    reValidateMode: 'onSubmit',
  });

  const currentEndDate = watch('end_date');

  const handleAddWeek = async () => {
    const currentDate = Temporal.PlainDateTime.from(currentEndDate);
    const newValue = currentDate.add({ weeks: 1 });
    setValue('end_date', newValue.toString());
    await trigger('end_date');
  };

  const validateEmails = async (value: string) => {
    let uids: string[] = [];
    try {
      uids = parseUniqueValuesFromString(value, MAX_UIDS);
    } catch (error) {
      return error instanceof Error ? error.message : 'تجزیه شناسه‌های کاربری ناموفق بود';
    }

    if (uids.length === 0) {
      return 'حداقل یک شناسه کاربری (UID) الزامی است';
    }

    const invalidEmails = uids.filter((uid) => !z.email().safeParse(uid).success);

    if (invalidEmails.length > 0) {
      return `شناسه‌های کاربری زیر نامعتبر هستند: «${invalidEmails.join('»، «')}»`;
    }

    const params = new URLSearchParams();
    params.append('uids', uids.join(','));
    let resp: Response | null = null;
    try {
      resp = await fetch(`${window.location.pathname}/extension/check?${params.toString()}`);
    } catch {
      return 'اعتبارسنجی شناسه‌های کاربری ناموفق بود';
    }

    if (!resp.ok) return 'اعتبارسنجی شناسه‌های کاربری ناموفق بود';

    const { success, data } = z
      .object({ invalidUids: z.array(z.string()) })
      .safeParse(await resp.json());
    if (!success) return 'بررسی شناسه‌های کاربری ناموفق بود';

    const validCount = uids.length - data.invalidUids.length;
    if (validCount < 1) {
      return 'تنها دانشجویان ثبت‌نام‌شده را می‌توان به تمدید اضافه کرد';
    }

    if (data.invalidUids.length > 0) {
      setStage({ type: 'confirming', unenrolledUids: data.invalidUids });
      return false;
    }
    return true;
  };

  const saveMutation = useMutation({
    mutationFn: async (formData: ExtensionFormValues) => {
      const body = {
        __csrf_token: csrfToken,
        __action: data?.type === 'edit' ? 'edit_extension' : 'add_extension',
        name: formData.name.trim(),
        end_date: formData.end_date,
        extension_id: data?.type === 'edit' ? data.extensionId : undefined,
        uids: formData.uids.trim(),
      };
      const resp = await fetch(window.location.pathname, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        const body = await resp.json();
        throw new Error(body.error);
      }
    },
    onSuccess,
  });

  const onFormSubmit = async (data: ExtensionFormValues) => {
    saveMutation.mutate(data);
  };

  if (stage.type === 'confirming') {
    return (
      <Modal show={data !== null} backdrop="static" onHide={() => setStage({ type: 'editing' })}>
        <Modal.Header closeButton>
          <Modal.Title>تأیید دانشجویان ثبت‌نام‌نشده</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p>شناسه‌های کاربری زیر در این ترم ثبت‌نام نکرده‌اند:</p>
          <div className="mb-3 p-3 bg-light border rounded">
            {stage.unenrolledUids.map((uid) => (
              <div key={uid}>{uid}</div>
            ))}
          </div>
          <p>
            آیا می‌خواهید به ویرایش ادامه دهید یا تمدید را در هر صورت ذخیره کنید؟ تمدیدها برای
            دانشجویان ثبت‌نام‌نشده نادیده گرفته می‌شوند.
          </p>
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            className="btn btn-outline-secondary"
            disabled={saveMutation.isPending}
            onClick={() => setStage({ type: 'editing' })}
          >
            ادامه ویرایش
          </button>
          <button
            type="button"
            className="btn btn-warning"
            disabled={saveMutation.isPending}
            onClick={handleSubmit((data, event) => {
              event?.preventDefault();
              saveMutation.mutate(data);
            })}
          >
            {saveMutation.isPending ? 'در حال ذخیره...' : 'ذخیره در هر صورت'}
          </button>
        </Modal.Footer>
      </Modal>
    );
  }

  return (
    <Modal
      show={show}
      backdrop="static"
      onHide={onHide}
      onExited={() => {
        setStage({ type: 'editing' });
        saveMutation.reset();
        onExited();
      }}
    >
      <Modal.Header closeButton>
        <Modal.Title>{data?.type === 'add' ? 'افزودن تمدید' : 'ویرایش تمدید'}</Modal.Title>
      </Modal.Header>
      <form onSubmit={handleSubmit(onFormSubmit)}>
        <Modal.Body>
          <div className="mb-3">
            <label className="form-label" htmlFor="ext-name">
              نام تمدید (اختیاری)
            </label>
            <input id="ext-name" type="text" className="form-control" {...register('name')} />
          </div>
          <div className="mb-3">
            <div className="d-flex justify-content-between align-items-center mb-2">
              <label className="form-label" htmlFor="ext-date">
                تاریخ پایان
              </label>
              <button
                type="button"
                className={clsx('btn btn-outline-primary btn-sm', !currentEndDate && 'disabled')}
                onClick={handleAddWeek}
              >
                +۱ هفته
              </button>
            </div>
            <Controller
              control={control}
              name="end_date"
              rules={{
                required: 'تاریخ پایان الزامی است',
                validate: (value) => {
                  if (!courseInstanceEndDate) return true;
                  const enteredDate = plainDateTimeStringToDate(value, courseInstanceTimezone);
                  // edit mode has no validation on the end date
                  return (
                    data?.type === 'edit' ||
                    enteredDate > courseInstanceEndDate ||
                    'تاریخ پایان باید بعد از تاریخ پایان دوره باشد'
                  );
                },
              }}
              render={({ field }) => (
                <JalaliDateTimePicker
                  id="ext-date"
                  name={field.name}
                  value={field.value}
                  timezone={courseInstanceTimezone}
                  className={clsx(errors.end_date && 'is-invalid')}
                  aria-invalid={!!errors.end_date}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                />
              )}
            />
            {errors.end_date && (
              <div className="form-text text-danger">{errors.end_date.message}</div>
            )}
            <small className="form-text">تاریخ پایان فعلی دوره: {currentUnpublishText}</small>
          </div>
          {saveMutation.isError && (
            <Alert variant="danger" dismissible onClose={() => saveMutation.reset()}>
              {saveMutation.error.message}
            </Alert>
          )}
          <div className="mb-0">
            <label className="form-label" htmlFor="ext-uids">
              شناسه‌های کاربری (UID)
            </label>
            <textarea
              id="ext-uids"
              className={clsx('form-control', errors.uids && 'is-invalid')}
              aria-errormessage={errors.uids ? 'ext-uids-error' : undefined}
              aria-describedby="ext-uids-help"
              rows={5}
              {...register('uids', {
                validate: validateEmails,
              })}
            />
            {errors.uids && !errors.uids.message?.toString().startsWith('UNENROLLED:') && (
              <div className="form-text text-danger" id="ext-uids-error">
                {String(errors.uids.message)}
              </div>
            )}
            <small id="ext-uids-help" className="form-text">
              شناسه‌های کاربری را با کاما، فاصله یا خط جدید از هم جدا کنید.
            </small>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            className="btn btn-outline-secondary"
            disabled={saveMutation.isPending}
            onClick={() => {
              setStage({ type: 'editing' });
              saveMutation.reset();
              onHide();
            }}
          >
            انصراف
          </button>
          <button type="submit" className="btn btn-primary" disabled={saveMutation.isPending}>
            {saveMutation.isPending ? 'در حال ذخیره...' : 'ذخیره'}
          </button>
        </Modal.Footer>
      </form>
    </Modal>
  );
}
