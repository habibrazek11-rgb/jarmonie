import { JAR_URL } from './Brand';
import { Icon } from './Icon';
import { Modal } from './Modal';

/**
 * Photo d'une fiche (produit ou catégorie), bord à bord sur toute la largeur du cadre ; bocal Jar'Monie à défaut.
 * Le conteneur doit être positionné et masquer ses débordements.
 */
export function Photo({ src, alt = '' }: { src: string | null; alt?: string }) {
  return src
    ? <img className="photo" src={src} alt={alt} loading="lazy" draggable={false} />
    : <img className="ph" src={JAR_URL} alt="" draggable={false} />;
}

/** Vignette carrée pour les listes et le panier. */
export function Thumb({ src }: { src: string | null }) {
  return <span className="thumb"><Photo src={src} /></span>;
}

/** Photo entière, jamais rognée, en grand format. */
export function PhotoViewer({ src, title, onClose }: { src: string; title: string; onClose: () => void }) {
  return (
    <Modal title={title} onClose={onClose} wide footer={<button className="btn" data-autofocus onClick={onClose}><Icon name="x" size={18} />Fermer</button>}>
      <img className="photo-view" src={src} alt={title} />
    </Modal>
  );
}
