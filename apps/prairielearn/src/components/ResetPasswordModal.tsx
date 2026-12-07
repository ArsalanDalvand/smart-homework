import { useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';

export function ResetPasswordModal({
  show,
  user,
  csrfToken,
  title = 'تغییر رمز عبور',
  onHide,
  onSubmit,
  onSuccess,
}: {
  show: boolean;
  user: { id: string; uid: string; name?: string | null; uin?: string | null } | null;
  csrfToken?: string;
  title?: string;
  onHide: () => void;
  onSubmit?: (newPassword: string) => Promise<void>;
  onSuccess?: (message: string) => void;
}) {
  const [password, setPassword] = useState(() => user?.uin ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!user) return;
    if (password.length < 6) {
      setError('رمز عبور باید حداقل ۶ کاراکتر باشد.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccess(null);

    try {
      if (onSubmit) {
        await onSubmit(password);
        const msg = `رمز عبور با موفقیت به «${password}» تغییر یافت.`;
        setSuccess(msg);
        if (onSuccess) onSuccess(msg);
      } else {
        const res = await fetch(window.location.pathname, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            __action: 'reset_password',
            __csrf_token: csrfToken,
            user_id: user.id,
            new_password: password,
          }),
        });

        if (!res.ok) {
          const text = await res.text();
          throw new Error(text || 'خطا در تغییر رمز عبور');
        }

        const data = await res.json();
        const msg = data.message || `رمز عبور با موفقیت به «${password}» تغییر یافت.`;
        setSuccess(msg);
        if (onSuccess) onSuccess(msg);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'خطا در برقراری ارتباط با سرور';
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal show={show} onHide={onHide}>
      <Form onSubmit={handleSubmit}>
        <Modal.Header closeButton>
          <Modal.Title as="h2" className="h4">
            {title}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {error && <Alert variant="danger">{error}</Alert>}
          {success && <Alert variant="success">{success}</Alert>}

          {user && (
            <p>
              تغییر رمز برای <strong>{user.name ?? user.uid}</strong> ({user.uid})
            </p>
          )}

          <Form.Group className="mb-3" controlId="resetPasswordInput">
            <Form.Label>رمز عبور جدید:</Form.Label>
            <Form.Control
              type="text"
              className="font-monospace"
              disabled={loading}
              minLength={6}
              placeholder="حداقل ۶ کاراکتر"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Form.Group>

          {user?.uin && (
            <div className="mb-3">
              <Button
                variant="outline-secondary"
                size="sm"
                type="button"
                disabled={loading}
                onClick={() => setPassword(user.uin ?? '')}
              >
                تنظیم به شماره دانشجویی / پرسنلی ({user.uin})
              </Button>
            </div>
          )}

          <div className="text-muted small">
            رمز عبور بلافاصله تغییر کرده و کاربر می‌تواند با این رمز وارد سامانه شود.
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" disabled={loading} onClick={onHide}>
            بستن
          </Button>
          <Button variant="primary" type="submit" disabled={loading || password.length < 6}>
            {loading ? 'در حال ثبت...' : 'ثبت رمز جدید'}
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
}
