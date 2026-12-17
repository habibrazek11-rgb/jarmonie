import jarUrl from '@brand/jarmonie-bocal-mono.svg';
import logotypeUrl from '@brand/jarmonie-logotype.png';
import markUrl from '@brand/jarmonie-mark.svg';

export const JAR_URL = jarUrl;
export const LOGOTYPE_URL = logotypeUrl;
export const MARK_URL = markUrl;

export function JarMark({ className, label = "Jar'Monie" }: { className?: string; label?: string }) {
  return <img src={markUrl} className={className} alt={label} draggable={false} />;
}

export function Logotype({ className }: { className?: string }) {
  return <img src={logotypeUrl} className={className} alt="Jar'Monie — L'harmonie du goût préservée" draggable={false} />;
}
